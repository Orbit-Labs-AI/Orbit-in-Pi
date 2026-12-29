import type { AcpProfile } from "../agy/types.ts";
import { JobQueue } from "../kit/process-state.ts";
import { errorMessage } from "../kit/text.ts";
import type { SteerMode } from "../settings.ts";
import { Timer, within } from "../system/timer.ts";
import { redactSecrets } from "../text/redact.ts";
import { ActivityQueue } from "./activity-queue.ts";
import { isActiveStatus } from "./tool-calls.ts";
import type {
  BridgeToolCall,
  SteerDeliveryResult,
  TurnActivity,
  TurnHandle,
  TurnOutcome,
  TurnUpdate,
} from "./turn-types.ts";
import type { AcpContentBlock, AcpPromptUsage, Quiet } from "./types.ts";
import { addAcpPromptUsage, endingOf } from "./usage.ts";

const MINUTE_MS = 60_000;
/** How long AGY may take to end a prompt that was called off: for a steer that replaces it, and for good. */
const REPLACE_MS = 5_000;
const CANCEL_MS = 1_500;
/** A silence is counted in parts: after a sleep of the machine one long timer would be over at once. */
const PARTS = 20;

export interface TurnOptions {
  readonly id: string;
  readonly sessionId: string;
  readonly promptBlocks: AcpContentBlock[];
  readonly signal?: AbortSignal;
  /** Limits in minutes; 0 is none. */
  readonly timeoutMin: number;
  readonly inactivityMin: number;
  readonly steerMode: SteerMode;
  onDone?(): void;
  /** When an agent AGY started last did something: while they work, AGY itself can be silent for long. */
  agentsSeenAt?(): number;
  /** The second half of the time that silence may last has begun; undefined once somebody is heard again. */
  onQuiet?(quiet: Quiet | undefined): void;
}

interface TurnConnection {
  prompt(sessionId: string, blocks: AcpContentBlock[]): Promise<{ stopReason: string; usage?: AcpPromptUsage }>;
  cancel(sessionId: string): void;
  check(): void;
}

const refused = (reason: string): SteerDeliveryResult => ({ delivered: false, via: "none", reason });

/** One prompt, and one more for each steer: a second prompt takes the answer over, and AGY ends the first at once. */
export class ActiveTurn implements TurnHandle {
  readonly id: string;
  readonly profile: AcpProfile;
  readonly sessionId: string;
  readonly outcome: Promise<TurnOutcome>;
  readonly #options: TurnOptions;
  readonly #connection: TurnConnection;
  readonly #queue = new ActivityQueue<TurnActivity>();
  readonly #cap = new Timer();
  readonly #stall = new Timer();
  /** Interrupting steers, one after another: two at once would each cancel the other's prompt. */
  readonly #interrupts = new JobQueue();
  readonly #runningTools = new Set<string>();
  readonly #bridgeCalls = new Set<string>();
  #settle!: (outcome: TurnOutcome) => void;
  #settled = false;
  #cancelled = false;
  #replacing = false;
  #isQuiet = false;
  #parked = 0;
  #pauses = 0;
  #prompts = 0;
  #usage: AcpPromptUsage | undefined;
  #current: Promise<void> = Promise.resolve();

  constructor(profile: AcpProfile, options: TurnOptions, connection: TurnConnection) {
    this.id = options.id;
    this.profile = profile;
    this.sessionId = options.sessionId;
    this.#options = options;
    this.#connection = connection;
    this.outcome = new Promise((resolve) => {
      this.#settle = resolve;
    });
    const { signal, timeoutMin, promptBlocks } = options;
    if (signal?.aborted) {
      this.#cancelled = true;
      // After construction, so that whoever starts the turn has its handle before it ends.
      queueMicrotask(() => this.#end("aborted", "cancelled"));
      return;
    }
    signal?.addEventListener("abort", this.#abort, { once: true });
    if (timeoutMin > 0)
      this.#cap.after(timeoutMin * MINUTE_MS, () =>
        this.#giveUp("timeout", `ACP turn exceeded overall timeout (${Math.round(timeoutMin)}m)`),
      );
    this.#watch();
    this.#send(promptBlocks);
  }

  get settled(): boolean {
    return this.#settled;
  }

  get isPaused(): boolean {
    return this.#pauses > 0;
  }

  next(): Promise<TurnActivity | null> {
    return this.#queue.next();
  }

  nextWithin(ms: number): Promise<TurnActivity | null> {
    return this.#queue.next(Math.max(0, ms));
  }

  pushUpdate(event: TurnUpdate): void {
    if (this.#settled) return;
    if (event.type === "tool_call" || event.type === "tool_call_update") this.#noteTool(event);
    this.#watch();
    this.#queue.push(event);
  }

  pushBridgeCall(call: BridgeToolCall): void {
    if (this.#settled) {
      call.reject(new Error("The ACP turn has already ended"));
      return;
    }
    this.#parked++;
    this.#watch();
    this.#queue.push({ type: "bridge_call", call });
  }

  noteUnparked(): void {
    this.#parked = Math.max(0, this.#parked - 1);
    this.#watch();
  }

  pauseInactivity(): void {
    this.#pauses++;
    this.#watch();
  }

  resumeInactivity(): void {
    this.#pauses = Math.max(0, this.#pauses - 1);
    this.#watch();
  }

  async steer(blocks: AcpContentBlock[], mode: SteerMode = this.#options.steerMode): Promise<SteerDeliveryResult> {
    if (this.#settled) return refused("turn already settled");
    if (this.#cancelled) return refused("turn is being cancelled");
    if (!blocks.length) return refused("empty steering blocks");
    this.#watch();
    if (mode === "interrupt") return this.#interrupts.run(() => this.#replace(blocks));
    this.#send(blocks);
    return { delivered: true, via: "concurrent-prompt" };
  }

  async cancel(): Promise<void> {
    if (this.#settled) return;
    if (!this.#cancelled) {
      this.#cancelled = true;
      this.#replacing = false;
      this.#callOff();
    }
    if ((await within(CANCEL_MS, this.outcome)) || this.#settled) return;
    this.#connection.check();
    this.#end("aborted", "cancelled");
  }

  forceFail(reason: string): void {
    this.#fail(reason);
  }

  readonly #abort = (): void => void this.cancel();

  async #replace(blocks: AcpContentBlock[]): Promise<SteerDeliveryResult> {
    if (this.#settled || this.#cancelled) return refused("turn already settled");
    this.#replacing = true;
    this.#callOff();
    await within(REPLACE_MS, this.#current);
    this.#replacing = false;
    if (this.#settled || this.#cancelled) return refused("turn aborted during interrupt");
    this.#queue.push({ type: "steer_boundary" });
    this.#send(blocks);
    return { delivered: true, via: "interrupt-prompt" };
  }

  #callOff(): void {
    try {
      this.#connection.cancel(this.sessionId);
    } catch {
      // The connection is gone, and says so itself.
    }
  }

  /** Sends a prompt. Only the answer to the last one ends the turn. */
  #send(blocks: AcpContentBlock[]): void {
    const prompt = ++this.#prompts;
    const replaced = (): boolean => prompt < this.#prompts || this.#replacing;
    this.#current = this.#connection.prompt(this.sessionId, blocks).then(
      ({ stopReason, usage }) => {
        if (usage) this.#usage = addAcpPromptUsage(this.#usage, usage);
        if (replaced()) return;
        const { status, error } = endingOf(stopReason);
        this.#end(this.#cancelled ? "aborted" : status, stopReason, error);
      },
      (error: unknown) => {
        if (!replaced()) this.#fail(redactSecrets(errorMessage(error)));
      },
    );
  }

  /** A tool of AGY's own that runs, such as a long build, is no stall; a call of Pi's tools parks instead. */
  #noteTool({ toolCallId: id, status, isBridgeCall, agentId }: Extract<TurnUpdate, { toolCallId: string }>): void {
    // An agent's steps tell when its tool is done; not every end of one is handed on.
    if (agentId) return;
    const isBridge = isBridgeCall || this.#bridgeCalls.has(id);
    const calls = isBridge ? this.#bridgeCalls : this.#runningTools;
    if (isActiveStatus(status)) calls.add(id);
    else calls.delete(id);
    if (isBridge) this.#runningTools.delete(id);
  }

  #watch(): void {
    this.#stall.stop();
    this.#tellQuiet(undefined);
    const { inactivityMin } = this.#options;
    const busy = this.#parked > 0 || this.#pauses > 0 || this.#runningTools.size > 0;
    if (inactivityMin > 0 && !this.#settled && !busy) this.#listen(inactivityMin * MINUTE_MS);
  }

  #listen(limitMs: number): void {
    const since = Date.now();
    let parts = 0;
    this.#stall.every(limitMs / PARTS, () => {
      if (++parts < PARTS / 2) return;
      if ((this.#options.agentsSeenAt?.() ?? 0) > since) this.#watch();
      else if (parts < PARTS) this.#tellQuiet({ quietMs: (parts / PARTS) * limitMs, limitMs });
      else
        this.#giveUp(
          "inactivity_timeout",
          `ACP turn timed out after ${Math.round(limitMs / MINUTE_MS)}m of inactivity`,
        );
    });
  }

  #tellQuiet(quiet: Quiet | undefined): void {
    if (quiet || this.#isQuiet) this.#options.onQuiet?.(quiet);
    this.#isQuiet = quiet !== undefined;
  }

  #giveUp(stopReason: string, error: string): void {
    this.#callOff();
    this.#connection.check();
    this.#end("error", stopReason, error);
  }

  #fail(error: string): void {
    if (this.#cancelled) this.#end("aborted", "cancelled");
    else this.#end("error", "error", error);
  }

  #end(status: TurnOutcome["status"], stopReason: string, error?: string): void {
    if (this.#settled) return;
    this.#settled = true;
    this.#tellQuiet(undefined);
    this.#stall.stop();
    this.#cap.stop();
    this.#options.signal?.removeEventListener("abort", this.#abort);
    this.#queue.close();
    this.#options.onDone?.();
    const usage = this.#usage;
    this.#settle({
      sessionId: this.sessionId,
      profile: this.profile,
      status,
      stopReason,
      ...(usage ? { usage } : {}),
      ...(error ? { error } : {}),
    });
  }
}
