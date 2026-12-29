import { randomUUID } from "node:crypto";
import type { AssistantMessage, AssistantMessageEvent, Usage } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { modeOf } from "./contract/observation.ts";
import type {
  AgentMode,
  AgentObservation,
  AgentObservationV2,
  AgentTarget,
  AnyObservation,
} from "./kit/metrics/contract.ts";
import { readObservation } from "./kit/metrics/observation.ts";
import { isCount, isMeasure } from "./numbers.ts";
import { StoredTurns } from "./recording/stored-turns.ts";
import { isDeltaKind, ReasoningLead } from "./requests/request-meter.ts";
import { isPlaceholder } from "./usage/billing.ts";

/** Fields later releases added. Receivers of earlier ones refuse a report that has them. */
const LATER_FIELDS = ["hiddenReasoningTokens", "costFromProvider"];

interface BridgeOptions<T extends AnyObservation> extends AgentTarget {
  source: string;
  /** This run of the agent, not only its role or name, which can come again. */
  agentId: string;
  /** Hands a report to the parent's event bus, or to whatever leads there. */
  emit: (observation: T) => void;
  /** Whether the receiver of reports sent as JSON knows the fields later releases added. A local one always gets them. */
  extendedUsage?: boolean;
}

export type AgentBridgeOptions = BridgeOptions<AgentObservation>;

export interface AgentBridgeV2Options extends BridgeOptions<AgentObservationV2> {
  /** How the agent works with others; told by its source when it is left out. */
  mode?: AgentMode;
  /** The agent that started this one, when that is not the session itself. */
  parentAgentId?: string | null;
}

const count = (value: unknown): number | null => (isCount(value) ? value : null);

/** A part of a count, unless one of them is unknown or the part is larger. */
const partOf = (whole: number | null, value: unknown): number | null =>
  whole !== null && isCount(value) && value <= whole ? value : null;

/** The output with its reasoning; neither when they contradict each other. */
function outputOf(usage: Usage | undefined): Pick<AnyObservation, "outputTokens" | "reasoningTokens"> {
  const outputTokens = count(usage?.output);
  const reasoningTokens = count(usage?.reasoning);
  const fits = reasoningTokens === null || reasoningTokens <= (outputTokens ?? 0);
  return fits && outputTokens !== null
    ? { outputTokens, reasoningTokens }
    : { outputTokens: null, reasoningTokens: null };
}

type OwnFields<T extends AnyObservation> = Omit<T, Exclude<keyof AgentObservation, "version">>;

/** What a contract adds to the fields both have. */
interface Contract<T extends AnyObservation> {
  started(ctx: ExtensionContext): OwnFields<T>;
  ended(message: AssistantMessage, ctx: ExtensionContext): Partial<T>;
}

/** Observes an agent's requests from inside its session, and reports each at its start, first token and end. */
class RequestObserver<T extends AnyObservation> {
  readonly #options: BridgeOptions<T>;
  readonly #contract: Contract<T>;
  readonly #turns = new StoredTurns();
  #report: T | undefined;
  #start: number | undefined;
  #reasoning = new ReasoningLead();
  /** The share of the reasoning decoded before the first token; known once the reply ended. */
  #lead: number | undefined;

  constructor(options: BridgeOptions<T>, contract: Contract<T>) {
    // Copied: an agent that runs must not change its place when the caller reuses the options.
    this.#options = { ...options };
    this.#contract = contract;
  }

  attach(pi: ExtensionAPI): void {
    pi.on("context_with_system", (_event, ctx) => this.#begin(true, ctx));
    pi.on("message_update", ({ assistantMessageEvent }) => this.#observe(assistantMessageEvent));
    pi.on("message_end", ({ message }, ctx) => {
      if (message.role === "assistant") this.#replyEnded(ctx);
    });
    pi.on("turn_start", (_event, ctx) => this.#complete(ctx));
    pi.on("session_before_compact", (_event, ctx) => this.#complete(ctx));
    pi.on("agent_end", (_event, ctx) => this.#complete(ctx));
    pi.on("agent_settled", () => this.#interrupt());
    pi.on("session_shutdown", () => this.#interrupt());
  }

  get #elapsed(): number | null {
    return this.#start === undefined ? null : performance.now() - this.#start;
  }

  /** `seen` is false when the reply came without its request. */
  #begin(seen: boolean, ctx: ExtensionContext): void {
    this.#interrupt();
    const { source, agentId, sessionId, anchorId, toolCallId } = this.#options;
    this.#start = seen ? performance.now() : undefined;
    this.#reasoning = new ReasoningLead();
    this.#lead = undefined;
    // SAFETY: the contract gives every field of T that AgentObservation does not have, and the version.
    this.#report = {
      source,
      agentId,
      requestId: randomUUID(),
      sessionId,
      anchorId,
      toolCallId,
      sequence: 0,
      state: "running",
      provider: ctx.model?.provider ?? null,
      model: ctx.model?.id ?? null,
      timingBasis: seen ? "context_with_system" : "unavailable",
      elapsedMs: seen ? 0 : null,
      ttftMs: null,
      responseMs: null,
      outputTokens: null,
      reasoningTokens: null,
      stopReason: null,
      ...this.#contract.started(ctx),
    } as unknown as T;
    this.#send();
  }

  #observe(update: AssistantMessageEvent): void {
    const report = this.#report;
    if (!report || this.#lead !== undefined) return;
    const output = isDeltaKind(update.type) && "delta" in update && update.delta !== "";
    this.#reasoning.note(update.type, output, performance.now());
    if (!output || report.ttftMs !== null) return;
    report.elapsedMs = report.ttftMs = this.#elapsed;
    this.#send();
  }

  /** The clock stops here, before the tools run. The usage is final only once Pi has stored the reply. */
  #replyEnded(ctx: ExtensionContext): void {
    if (!this.#report) this.#begin(false, ctx);
    if (this.#report) this.#report.responseMs = this.#elapsed;
    this.#lead = this.#reasoning.share(performance.now());
    this.#turns.replied();
  }

  #complete(ctx: ExtensionContext): void {
    const message = this.#turns.take(ctx)?.message;
    const report = this.#report;
    if (!message || !report || this.#lead === undefined) return;
    const { provider, model, responseModel, stopReason, usage } = message;
    const measured = outputOf(isPlaceholder(message) ? undefined : usage);
    const { reasoningTokens } = measured;
    const hidden = reasoningTokens === null ? {} : { hiddenReasoningTokens: Math.round(reasoningTokens * this.#lead) };
    Object.assign(
      report,
      { state: "complete", elapsedMs: this.#elapsed, provider, model: responseModel ?? model, stopReason, ...measured },
      { reasoningStreamed: this.#lead <= 0.5, ...hidden },
      this.#contract.ended(message, ctx),
    );
    this.#send();
    this.#report = undefined;
  }

  #interrupt(): void {
    if (!this.#report) return;
    this.#report.state = "interrupted";
    this.#report.elapsedMs = this.#elapsed;
    this.#send();
    this.#report = undefined;
  }

  #send(): void {
    const { extendedUsage, emit } = this.#options;
    const report = readObservation(this.#report) as T | undefined;
    if (!report) throw new Error("Invalid Pi Metrics agent bridge identifiers or measurements.");
    // JSON leaves them out then, while a receiver in this process still reads them.
    const later = extendedUsage ? [] : LATER_FIELDS.filter((field) => Object.hasOwn(report, field));
    for (const field of later) Object.defineProperty(report, field, { enumerable: false });
    emit(report);
    if (this.#report) this.#report.sequence++;
  }
}

/**
 * An extension for an agent that runs in a Pi SDK session of its own: it reports the agent's requests to the session
 * that started it. Numbers and identifiers leave the agent, and never a text.
 */
export function createAgentMetricsBridge(options: AgentBridgeOptions): (pi: ExtensionAPI) => void {
  return (pi) =>
    new RequestObserver<AgentObservation>(options, {
      started: () => ({ version: 1 }),
      ended: () => ({}),
    }).attach(pi);
}

function sessionOf({
  sessionManager,
}: ExtensionContext): Pick<AgentObservationV2, "childSessionId" | "childSessionFile"> {
  return {
    childSessionId: sessionManager.getSessionId() || null,
    childSessionFile: sessionManager.getSessionFile() ?? null,
  };
}

function contextOf(ctx: ExtensionContext): Pick<AgentObservationV2, "contextTokens" | "contextWindow"> {
  const usage = ctx.getContextUsage();
  return { contextTokens: count(usage?.tokens), contextWindow: count(usage?.contextWindow) };
}

/** What is unknown at the end of a reply stays as it was at its start. */
const known = <T extends object>(fields: T): Partial<T> =>
  Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null)) as Partial<T>;

/** What only the second contract says of a request. */
function usageFields(usage: Usage | undefined): Partial<AgentObservationV2> {
  const cacheWriteTokens = count(usage?.cacheWrite);
  const cost = usage?.cost;
  const costUsd = isMeasure(cost?.total) ? cost.total : null;
  return {
    inputTokens: count(usage?.input),
    cacheReadTokens: count(usage?.cacheRead),
    cacheWriteTokens,
    cacheWrite1hTokens: partOf(cacheWriteTokens, usage?.cacheWrite1h),
    imageOutputTokens: partOf(outputOf(usage).outputTokens, usage?.imageOutput),
    costUsd,
    ...(costUsd !== null && cost?.totalFromProvider === true ? { costFromProvider: true } : {}),
  };
}

/** The same with the whole usage of each request, its price, the agent's context and its place among other agents. */
export function createAgentMetricsBridgeV2(options: AgentBridgeV2Options): (pi: ExtensionAPI) => void {
  const { source, mode = modeOf(source), parentAgentId = null } = options;
  return (pi) =>
    new RequestObserver<AgentObservationV2>(options, {
      started: (ctx) => ({
        version: 2,
        mode,
        parentAgentId,
        ...sessionOf(ctx),
        ...contextOf(ctx),
        inputTokens: null,
        cacheReadTokens: null,
        cacheWriteTokens: null,
        cacheWrite1hTokens: null,
        imageOutputTokens: null,
        costUsd: null,
      }),
      // An estimate of the context that a provider sends in place of usage is no spending of the agent.
      ended: (message, ctx) => ({
        ...known({ ...sessionOf(ctx), ...contextOf(ctx) }),
        ...usageFields(isPlaceholder(message) ? undefined : message.usage),
      }),
    }).attach(pi);
}
