import { AGENT_TOOLS, SWARM_TOOLS } from "../acp/tool-calls.ts";
import type { BridgeToolCall, TurnActivity, TurnOutcome } from "../acp/turn-types.ts";
import type { ConversationRef } from "../acp/types.ts";
import type { AgyEvent } from "../entries.ts";
import { boundaryFingerprint } from "../history/messages.ts";
import { PROVIDER_ID } from "../identity.ts";
import { errorMessage } from "../kit/text.ts";
import { swarmStarted } from "../sessions/binding.ts";
import type { UsageLedger } from "./ledger.ts";
import { planOf, toolEvent, type NativeCall } from "./native-tools.ts";
import type { PiRequest } from "./request.ts";
import type { RunningTurn } from "./running-turn.ts";
import { SilenceWatch } from "./silence.ts";
import { syncedThrough } from "./sync.ts";
import type { TurnBridge, TurnListener, TurnUsage } from "./types.ts";

/** Calls AGY makes in one step arrive within milliseconds; they go into one message of Pi's. */
const BATCH_MS = 20;
/** AGY tells of a failure of its agent as text of the reply, and then ends the turn as if it had answered. */
const AGENT_FAILED = /^\s*⚠ agent executor error: ([^]+)$/;

export interface RelayServices {
  readonly bridge: TurnBridge;
  readonly ledger: UsageLedger;
  readonly usage: TurnUsage;
  readonly listener: TurnListener;
  /** How long AGY is silent before the user hears of it. */
  readonly silenceMs?: { readonly afterMs: number; readonly everyMs: number };
}

type Relayed = Exclude<TurnActivity, { type: "bridge_call" }>;
type Handlers = { readonly [K in Relayed["type"]]: (activity: Extract<Relayed, { type: K }>) => void };

const ignored = (): void => undefined;

/** Writes a running turn into one reply of Pi, until it calls a tool of Pi's or ends. */
export class TurnRelay {
  readonly #services: RelayServices;
  readonly #request: PiRequest;
  readonly #turn: RunningTurn;
  readonly #silence: SilenceWatch;
  #messageId: string | undefined;
  /** How AGY's agent failed, as long as nothing came after it. */
  #agentFailure: string | undefined;

  readonly #handlers: Handlers = {
    text_delta: ({ delta, signature, messageId }) => {
      const failure = AGENT_FAILED.exec(delta)?.[1];
      if (failure) this.#agentFailure = failure.trim();
      else this.#write("text", delta, signature, messageId);
    },
    thought_delta: ({ delta, signature, messageId }) => this.#write("thinking", delta, signature, messageId),
    // What follows answers a steer, and must not go on in the middle of a word.
    steer_boundary: () => {
      this.#silence.heard();
      this.#request.reply.closeBlock();
    },
    tool_call: (call) => {
      this.#agentGoesOn();
      const known = this.#turn.tools.note(call);
      if (!known) return;
      this.#request.reply.closeBlock();
      this.#tool(known, planOf(known));
    },
    tool_call_update: (update) => {
      const known = this.#turn.tools.note(update);
      if (known) this.#tool(known);
    },
    usage_update: ({ used }) => {
      this.#turn.occupancy = used;
    },
    content_block: ({ block }) => this.#show({ kind: "content_block", block }),
    mode_update: ({ mode }) => this.#show({ kind: "mode_change", mode }),
    plan_update: ({ entries }) => this.#show({ kind: "plan", planEntries: entries }),
    unknown_update: ({ sessionUpdate, raw }) => this.#show({ kind: "unknown_update", name: sessionUpdate, raw }),
    // AGY repeats the user's own messages.
    user_chunk: ignored,
  };

  constructor(services: RelayServices, request: PiRequest, turn: RunningTurn) {
    this.#services = services;
    this.#request = request;
    this.#turn = turn;
    this.#silence = new SilenceWatch({
      modelId: request.model.id,
      isPaused: () => turn.handle.isPaused,
      tell: (silence) => this.#tell((listener) => listener.silence(silence)),
      ...services.silenceMs,
    });
  }

  async run(): Promise<void> {
    const { signal, reply } = this.#request;
    const { handle } = this.#turn;
    const abort = (): void => {
      this.#silence.stop();
      void handle.cancel();
    };
    if (signal?.aborted) abort();
    signal?.addEventListener("abort", abort, { once: true });
    try {
      reply.start();
      this.#silence.heard();
      const calls = await this.#untilCalled();
      this.#silence.stop();
      if (calls) await this.#park(calls);
      else await this.#finish(await handle.outcome);
    } catch (error) {
      if (!reply.isOver) await this.#broke(errorMessage(error));
    } finally {
      this.#silence.stop();
      signal?.removeEventListener("abort", abort);
    }
  }

  get #conversation(): ConversationRef {
    const { handle, session } = this.#turn;
    return { id: handle.sessionId, profile: handle.profile, accountId: session.accountId };
  }

  /** Relays what AGY does. Resolves with the calls it makes of Pi's tools, or with nothing once the turn has ended. */
  async #untilCalled(): Promise<BridgeToolCall[] | undefined> {
    const { handle } = this.#turn;
    const calls: BridgeToolCall[] = [];
    for (;;) {
      const activity = await (calls.length ? handle.nextWithin(BATCH_MS) : handle.next());
      if (!activity) return calls.length ? calls : undefined;
      if (activity.type === "bridge_call") calls.push(activity.call);
      else await this.#relay(activity);
    }
  }

  async #relay(activity: Relayed): Promise<void> {
    const { options, model } = this.#request;
    if (activity.type !== "steer_boundary") await options.onProviderStreamEvent?.(activity, model);
    // SAFETY: the handler was looked up by the activity's own type.
    (this.#handlers[activity.type] as (activity: Relayed) => void)(activity);
  }

  #write(kind: "text" | "thinking", delta: string, signature?: string, messageId = this.#messageId): void {
    const { reply } = this.#request;
    this.#agentGoesOn();
    if (messageId !== this.#messageId && this.#messageId) reply.closeBlock();
    this.#messageId = messageId;
    if (delta) this.#silence.heard("generating");
    reply.write(kind, delta, signature);
  }

  #tool(call: NativeCall, event: AgyEvent = toolEvent(call)): void {
    const { tools } = this.#turn;
    const { toolCallId: id, status, name = "" } = call;
    this.#silence.tool(id, status);
    this.#show(event);
    const questions = status === "pending" ? call.askQuestions : undefined;
    if (questions && tools.isFirst("asks", id)) this.#turn.questions.push(...questions);
    // Also once the call is done: before that, the members may all be those of an earlier Swarm, whose work is over.
    if (SWARM_TOOLS.has(name) && tools.isFirst(`swarm ${status}`, id)) this.#swarm();
    if (AGENT_TOOLS.has(name) && tools.isFirst(`agent ${status}`, id))
      this.#tell((listener) => listener.subagent(this.#turn.session.id, this.#conversation));
  }

  #swarm(): void {
    const { session } = this.#turn;
    session.patch(swarmStarted(this.#conversation.id));
    this.#tell((listener) => listener.swarm(session.id, this.#conversation));
  }

  /** A failure that something came after did not end the turn. */
  #agentGoesOn(): void {
    if (this.#agentFailure) this.#show({ kind: "notice", text: `AGY: ${this.#agentFailure}` });
    this.#agentFailure = undefined;
  }

  #show(event: AgyEvent): void {
    const { id } = this.#turn.session;
    this.#tell((listener) => listener.show(id, { timestamp: Date.now(), ...event }, this.#conversation));
  }

  #replied(): void {
    if (this.#request.reply.hasText && !this.#turn.session.isOneOff)
      this.#tell((listener) => listener.replied(this.#conversation));
  }

  /** An error in what only shows something must not end the reply. */
  #tell(tell: (listener: TurnListener) => void): void {
    try {
      tell(this.#services.listener);
    } catch {
      // The reply itself has it, or AGY's conversation.
    }
  }

  /** Hands AGY's calls to Pi, which runs them and brings the results with its next request. */
  async #park(calls: readonly BridgeToolCall[]): Promise<void> {
    const { reply } = this.#request;
    const { ledger, usage } = this.#services;
    // Before the calls are written: pi-metrics would take the wait for the database for time AGY streamed.
    await ledger.bill(this.#turn, reply);
    reply.occupy(this.#turn.occupancy);
    this.#hasRequest();
    this.#replied();
    reply.callTools(calls);
    usage.turnSettled(this.#conversation.id);
  }

  async #finish(ended: TurnOutcome): Promise<void> {
    const { reply, signal } = this.#request;
    const { ledger, usage } = this.#services;
    const failure = this.#agentFailure;
    const outcome: TurnOutcome =
      ended.status === "ok" && failure ? { ...ended, status: "error", error: failure } : ended;
    this.#release("AGY turn ended before tool call resolved");
    if (outcome.status === "ok") this.#hasReply();
    else if (this.#turn.hasArrived()) this.#hasRequest();
    usage.turnSettled(this.#conversation.id);
    const isAborted = outcome.status === "aborted" || signal?.aborted === true;
    if (!isAborted && outcome.status === "ok") {
      const through = await ledger.bill(this.#turn, reply, outcome.usage, signal);
      this.#nameSource(through);
      const pending = this.#turn.questions.filter(({ handled }) => !handled);
      if (pending.length)
        this.#tell((listener) => {
          if (listener.asked(this.#turn.session.id, pending, reply.model)) reply.asksIn(this.#conversation.id);
        });
      this.#replied();
      if (signal?.aborted) reply.abort();
      else reply.finish(["max_tokens", "length"].includes(outcome.stopReason) ? "length" : "stop");
      return;
    }
    ledger.settle(this.#turn.session, this.#conversation.id);
    this.#replied();
    if (isAborted) reply.abort(outcome.error);
    else await this.#request.fail(outcome.error ?? "Antigravity turn failed");
  }

  async #broke(error: string): Promise<void> {
    const { reply, signal } = this.#request;
    if (this.#turn.hasArrived()) this.#hasRequest();
    this.#release("AGY stream failed");
    this.#replied();
    if (signal?.aborted) reply.abort(error);
    else await this.#request.fail(error);
  }

  #release(reason: string): void {
    const { bridge } = this.#services;
    const { session } = this.#turn;
    bridge.bindTurn(session.id, undefined);
    bridge.failPendingCalls(reason, session.id);
  }

  /** AGY has what Pi asked with this request, and is not told it again. */
  #hasRequest(): void {
    if (this.#turn.sessionOnly) return;
    const { messages } = this.#request;
    this.#turn.session.patch(
      syncedThrough(this.#turn.handle.profile, messages.length, boundaryFingerprint(messages.at(-1))),
    );
  }

  /** It has its own reply too, which Pi puts behind the request. */
  #hasReply(): void {
    if (this.#turn.sessionOnly) return;
    const { messages, reply } = this.#request;
    this.#turn.session.patch(
      syncedThrough(this.#turn.handle.profile, messages.length + 1, boundaryFingerprint(reply.message)),
    );
  }

  #nameSource(stepIdx: number): void {
    const { session } = this.#turn;
    if (session.isOneOff || !this.#messageId) return;
    this.#request.reply.comesFrom({
      conversationId: this.#conversation.id,
      messageId: this.#messageId,
      ...(stepIdx >= 0 ? { stepIdx } : {}),
      ...(session.accountId === PROVIDER_ID ? {} : { accountId: session.accountId }),
    });
  }
}
