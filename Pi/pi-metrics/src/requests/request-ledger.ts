import { average } from "../numbers.ts";
import type { DashboardCacheHealth, DashboardLatency, LiveFigures } from "../protocol/snapshot.ts";
import { CacheHealth } from "../usage/cache-health.ts";
import type { StoredRequest } from "./record.ts";
import type { Measurement } from "./request-meter.ts";
import type { RunRecord } from "./run-record.ts";
import type { StoredRequests } from "./stored-requests.ts";
import { Coverage } from "./throughput.ts";

const KEPT = 2048;

class Mean {
  #sum = 0;
  #count = 0;

  add(value: number): void {
    this.#sum += value;
    this.#count++;
  }

  get sum(): number {
    return this.#sum;
  }

  get value(): number | null {
    return average(this.#sum, this.#count);
  }
}

/** A mean with its extremes, and the percentiles of the latest values. */
class Distribution extends Mean {
  readonly #latest: number[] = [];
  #next = 0;
  #min = Infinity;
  #max = -Infinity;

  override add(value: number): void {
    super.add(value);
    this.#min = Math.min(this.#min, value);
    this.#max = Math.max(this.#max, value);
    this.#latest[this.#next] = value;
    this.#next = (this.#next + 1) % KEPT;
  }

  get min(): number | null {
    return this.#latest.length ? this.#min : null;
  }

  get max(): number | null {
    return this.#latest.length ? this.#max : null;
  }

  percentiles<const T extends readonly number[]>(...percents: T): { [K in keyof T]: number | null } {
    const sorted = this.#latest.toSorted((a, b) => a - b);
    const at = (percent: number): number | null =>
      sorted[Math.max(0, Math.ceil((percent / 100) * sorted.length) - 1)] ?? null;
    return percents.map(at) as { [K in keyof T]: number | null };
  }
}

export class RequestLedger {
  /** The replies whose record the session has. */
  readonly recorded = new Set<string>();
  readonly covered = new Coverage();
  readonly errors = new Map<number, number>();
  readonly cache = new CacheHealth();
  readonly ttft = new Distribution();
  /** The time to the first token of each activity, from the prompt of the user. */
  readonly runTtft = new Mean();
  count = 0;
  runCount = 0;
  latest: StoredRequest | undefined;
  latestRun: RunRecord | undefined;
  /** The last rate that was certain, shown while that of a running activity is not. */
  retainedRate: number | null = null;
  readonly #cachedTtft = new Mean();
  readonly #uncachedTtft = new Mean();
  readonly #wall = { streamMs: 0, compactionMs: 0, toolMs: 0 };

  restore(stored: StoredRequests): void {
    const { records, runs } = stored;
    for (const record of records) this.add(record);
    for (const run of runs) this.addRun(run);
    this.retainedRate = stored.lastRate;
    // Its session ended before it did.
    if (this.latestRun?.state === "running")
      this.latestRun = { ...this.latestRun, state: "interrupted", effectiveTps: null, recordingComplete: false };
  }

  add(record: StoredRequest): void {
    const { messageEntryId, ttftMs, streamMs, usage } = record;
    this.latest = record;
    this.recorded.add(messageEntryId);
    this.count++;
    this.covered.add(record);
    this.#wall.streamMs += streamMs ?? 0;
    if (ttftMs === null) return;
    this.ttft.add(ttftMs);
    (usage.cacheRead > 0 ? this.#cachedTtft : this.#uncachedTtft).add(ttftMs);
  }

  addRun(run: RunRecord): void {
    this.latestRun = run;
    this.runCount++;
    this.#wall.toolMs += run.toolWallMs;
    if (run.ttftMs !== null) this.runTtft.add(run.ttftMs);
  }

  addError(status: number): void {
    this.errors.set(status, (this.errors.get(status) ?? 0) + 1);
  }

  addCompaction(ms: number): void {
    this.#wall.compactionMs += Math.max(0, ms);
  }

  /** What moves while a request runs. The rate of an activity is unknown until its first request ended. */
  live(request: Measurement | undefined, activity: RunRecord | undefined): LiveFigures {
    const run = activity ?? this.latestRun;
    const running = run?.state === "running" ? run : undefined;
    return {
      activeTtftMs: request?.ttftMs ?? running?.ttftMs ?? null,
      liveObsTps: request?.liveTps ?? null,
      effTps: running ? running.effectiveTps : (run?.effectiveTps ?? this.covered.rate),
    };
  }

  latency(request: Measurement | undefined, activity: RunRecord | undefined): DashboardLatency {
    const run = activity ?? this.latestRun;
    const running = run?.state === "running" ? run.toolWallMs : 0;
    const { covered, ttft } = this;
    const [p50TtftMs, p95TtftMs] = ttft.percentiles(50, 95);
    return {
      ...this.live(request, activity),
      latestTtftMs: run?.ttftMs ?? this.latest?.ttftMs ?? null,
      meanTtftMs: ttft.value,
      p50TtftMs,
      p95TtftMs,
      minTtftMs: ttft.min,
      maxTtftMs: ttft.max,
      cachedAvgTtftMs: this.#cachedTtft.value,
      uncachedAvgTtftMs: this.#uncachedTtft.value,
      retainedEffTps: this.retainedRate,
      tpotMs: covered.outputTokens && covered.streamMs ? covered.streamMs / covered.outputTokens : null,
      coveredRequests: covered.requests,
      totalRequests: this.count,
      wallSplit: { ttftMs: ttft.sum, ...this.#wall, toolMs: this.#wall.toolMs + running },
    };
  }

  cacheHealth(cacheTtlMs: number): DashboardCacheHealth {
    const { cache } = this;
    return {
      latestHitPct: cache.latestHit,
      cumulativeHitPct: cache.cumulativeHit,
      prefixHitPct: cache.prefixHit,
      savingsUsd: cache.savings,
      withoutCacheUsd: cache.withoutCache,
      wasteTokens: cache.wasteTokens,
      wasteUsd: cache.waste,
      misses: { ...cache.misses },
      hitSteps: cache.hits,
      eligibleSteps: cache.compared,
      lastCallAtMs: cache.lastCallAt,
      cacheTtlMs,
    };
  }
}
