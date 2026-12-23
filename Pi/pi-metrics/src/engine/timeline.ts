import type { AssistantMessage } from "@earendil-works/pi-ai";
import { blocksOf, preview } from "../content.ts";
import type {
  TimingCorrection,
  TrajectoryEvent,
  TrajectoryEventKind,
  TrajectoryPoint,
  TurnSummary,
  TurnTokens,
} from "../protocol/snapshot.ts";
import type { StoredRequest } from "../requests/record.ts";
import { effectiveRate } from "../requests/throughput.ts";
import type { CacheStatus, CacheStep } from "../usage/cache-health.ts";
import { promptTokens, type Totals } from "../usage/totals.ts";

const NO_TOKENS: TurnTokens = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 };
const UNTIMED = { ttftMs: null, streamMs: null, effTps: null };

const MISS_EVENTS: Readonly<Partial<Record<CacheStatus, { kind: TrajectoryEventKind; label: string }>>> = {
  eviction: { kind: "cache_eviction", label: "Cache eviction" },
  partial: { kind: "cache_miss", label: "Partial cache miss" },
  idle_ttl: { kind: "cache_miss", label: "Cache TTL expired" },
};

type NewTurn = Pick<TurnSummary, "entryId" | "role" | "timestampMs" | "preview"> & Partial<TurnSummary>;
type NewEvent = Pick<TrajectoryEvent, "kind" | "label" | "detail"> & Partial<Pick<TrajectoryEvent, "severity">>;

interface Reply {
  readonly entryId: string;
  readonly message: AssistantMessage;
  readonly at: number;
  /** Undefined for a reply nobody is billed for. */
  readonly totals: Totals | undefined;
  readonly cache: CacheStep;
  readonly injections: number;
}

export const modelKey = ({ provider, model, responseModel }: AssistantMessage): string =>
  `${provider}/${responseModel ?? model}`;

export class Timeline {
  readonly turns: TurnSummary[] = [];
  readonly points: TrajectoryPoint[] = [];
  readonly events: TrajectoryEvent[] = [];
  readonly #turnOf = new Map<string, TurnSummary>();
  readonly #pointOf = new Map<string, TrajectoryPoint>();
  #model: string | undefined;

  turn(entryId: string): TurnSummary | undefined {
    return this.#turnOf.get(entryId);
  }

  addTurn(turn: NewTurn): TurnSummary {
    const added: TurnSummary = {
      turnIndex: this.turns.length,
      customType: null,
      isHarnessInjected: false,
      isEphemeral: false,
      harnessInjectionCount: 0,
      provider: null,
      model: null,
      stopReason: null,
      tokens: NO_TOKENS,
      costUsd: 0,
      ...UNTIMED,
      cacheStatus: "unknown",
      toolCount: 0,
      ...turn,
    };
    this.turns.push(added);
    this.#turnOf.set(added.entryId, added);
    return added;
  }

  addReply({ entryId, message, at, totals, cache, injections }: Reply): {
    turn: TurnSummary;
    point: TrajectoryPoint;
    events: TrajectoryEvent[];
  } {
    const { provider, model: requested, responseModel, stopReason, content } = message;
    const model = responseModel ?? requested;
    const { input, output, reasoning, cacheRead, cacheWrite } = totals ?? NO_TOKENS;
    const { cost: costUsd = 0, equivalentCost } = totals ?? {};
    const events = [this.#missEvent(cache, at), this.switchModel(modelKey(message), at), this.#stopEvent(message, at)];
    const shared = { entryId, timestampMs: at, costUsd, equivalentCost, cacheStatus: cache.status, model, stopReason };
    const turn = this.addTurn({
      ...shared,
      role: "assistant",
      harnessInjectionCount: injections,
      provider,
      tokens: { input, output, reasoning, cacheRead, cacheWrite },
      toolCount: blocksOf(content).filter(({ type }) => type === "toolCall").length,
      preview: preview(content),
    });
    const point: TrajectoryPoint = {
      ...shared,
      ...UNTIMED,
      stepIndex: this.points.length,
      cacheRead,
      freshInput: input,
      cacheWrite,
      output,
      reasoning,
      contextUsed: promptTokens({ input, cacheRead, cacheWrite }) + output,
    };
    this.points.push(point);
    this.#pointOf.set(entryId, point);
    return { turn, point, events: events.filter((event) => event !== undefined) };
  }

  /** Something that happened before the next reply, or at the step that is given. */
  addEvent(
    { severity = "info", ...event }: NewEvent,
    at: number,
    stepIndex: number | null = this.points.length,
  ): TrajectoryEvent {
    const added = { id: `evt-${this.events.length + 1}`, timestampMs: at, stepIndex, ...event, severity };
    this.events.push(added);
    return added;
  }

  get lastStep(): number | null {
    return this.points.at(-1)?.stepIndex ?? null;
  }

  switchModel(model: string, at: number): TrajectoryEvent | undefined {
    const before = this.#model;
    this.#model = model;
    if (!before || before === model) return undefined;
    return this.addEvent({ kind: "model_switch", label: `Model → ${model}`, detail: `Switched from ${before}` }, at);
  }

  /** Adds the times of a reply, which are known only once it is stored. */
  time(record: StoredRequest): TimingCorrection | undefined {
    const { messageEntryId: entryId, ttftMs, streamMs } = record;
    const turn = this.#turnOf.get(entryId);
    const point = this.#pointOf.get(entryId);
    if (!turn || !point) return undefined;
    const timing = { ttftMs, streamMs, effTps: effectiveRate(record) };
    Object.assign(turn, timing);
    Object.assign(point, timing);
    return { entryId, turnIndex: turn.turnIndex, stepIndex: point.stepIndex, ...timing };
  }

  #missEvent({ status, missedTokens, missedCost }: CacheStep, at: number): TrajectoryEvent | undefined {
    const miss = MISS_EVENTS[status];
    const detail = `Missed ${missedTokens} tok (+$${missedCost.toFixed(4)})`;
    return miss && this.addEvent({ ...miss, detail, severity: "warn" }, at);
  }

  #stopEvent(message: AssistantMessage, at: number): TrajectoryEvent | undefined {
    const detail = modelKey(message);
    if (message.stopReason === "aborted")
      return this.addEvent({ kind: "abort", label: "Turn aborted", detail, severity: "warn" }, at);
    if (message.stopReason !== "error") return undefined;
    return this.addEvent({ kind: "error", label: "Provider error", detail, severity: "error" }, at);
  }
}
