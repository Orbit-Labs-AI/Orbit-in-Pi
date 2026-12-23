import { randomUUID } from "node:crypto";
import type { RequestRecord } from "./record.ts";
import { Arrivals, since, SYSTEM_CLOCK, type Clock, type DeltaKind } from "./request-meter.ts";
import type { RunRecord, ToolTiming } from "./run-record.ts";
import { Coverage, THROUGHPUT_BASIS } from "./throughput.ts";

interface ToolCall {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly parentToolCallId?: string | undefined;
  /** Two requests can use the same call id. */
  readonly requestId?: string | undefined;
}

interface TimedCall extends ToolCall {
  readonly start: number;
  end: number | null;
  isError: boolean | null;
}

const keyOf = ({ toolCallId, requestId = "" }: Pick<ToolCall, "toolCallId" | "requestId">): string =>
  `${requestId}\0${toolCallId}`;

class ToolLog {
  readonly #calls = new Map<string, TimedCall>();
  #running = 0;
  #busySince = 0;
  #busyMs = 0;

  get count(): number {
    return this.#calls.size;
  }

  get running(): number {
    return this.#running;
  }

  start(call: ToolCall, now: number): void {
    if (this.#calls.has(keyOf(call))) return;
    this.#calls.set(keyOf(call), { ...call, start: now, end: null, isError: null });
    if (this.#running === 0) this.#busySince = now;
    this.#running++;
  }

  /** False for a call nobody saw start. */
  end(call: Pick<ToolCall, "toolCallId" | "requestId">, isError: boolean, now: number): boolean {
    const known = this.#calls.get(keyOf(call));
    if (known?.end === null) {
      known.end = now;
      known.isError = isError;
      this.#running--;
      if (this.#running === 0) this.#busyMs += now - this.#busySince;
    }
    return known !== undefined;
  }

  busyMs(now: number): number {
    return this.#busyMs + (this.#running ? now - this.#busySince : 0);
  }

  timings(runStart: number | null, now: number): ToolTiming[] {
    return [...this.#calls.values()].map((call) => ({
      requestId: call.requestId ?? null,
      toolCallId: call.toolCallId,
      toolName: call.toolName,
      ...(call.parentToolCallId ? { parentToolCallId: call.parentToolCallId } : {}),
      startOffsetMs: since(runStart, call.start),
      endOffsetMs: since(runStart, call.end),
      durationMs: (call.end ?? now) - call.start,
      finished: call.end !== null,
      isError: call.isError,
    }));
  }
}

const emptySums = () => ({
  coverage: new Coverage(),
  completedRequests: 0,
  reportedOutputTokens: 0,
  knownReasoningTokens: 0,
  positiveReasoningBreakdowns: 0,
  measuredRequestMs: 0,
  samplesComplete: true,
});

function including(before: ReturnType<typeof emptySums>, record: RequestRecord) {
  const coverage = Object.assign(new Coverage(), before.coverage);
  coverage.add(record);
  return {
    coverage,
    completedRequests: before.completedRequests + 1,
    reportedOutputTokens: before.reportedOutputTokens + record.usage.output,
    knownReasoningTokens: before.knownReasoningTokens + (record.reasoningTokens ?? 0),
    positiveReasoningBreakdowns: before.positiveReasoningBreakdowns + Number(record.reasoningBreakdown === "positive"),
    measuredRequestMs: before.measuredRequestMs + (record.responseMs ?? 0),
    samplesComplete: before.samplesComplete && record.samplesComplete,
  };
}

export class RunMeter {
  readonly id = randomUUID();
  readonly #clock: Clock;
  readonly #start: number | null;
  readonly #startedAt: string | null;
  readonly #arrivals = new Arrivals();
  readonly #tools = new ToolLog();
  readonly #requestIds: string[] = [];
  readonly #entryIds: string[] = [];
  #latest: string | undefined;
  #beforeLatest = emptySums();
  #sums = this.#beforeLatest;
  #loops = 1;
  #complete = true;

  /** `started` is false when the first request came without an agent_start. */
  constructor(started = true, clock = SYSTEM_CLOCK) {
    this.#clock = clock;
    this.#start = started ? clock.now() : null;
    this.#startedAt = started ? clock.date() : null;
  }

  nextLoop(): void {
    this.#loops++;
  }

  offset(): number | null {
    return since(this.#start, this.#clock.now());
  }

  markIncomplete(): void {
    this.#complete = false;
  }

  /** The number of the request in the activity. */
  startRequest(id: string): number {
    return this.#requestIds.push(id);
  }

  observe(kind: DeltaKind, now = this.#clock.now()): void {
    this.#arrivals.note(kind, now);
  }

  /** Called with a request's record when its reply ends, and with the final one when Pi has stored it. */
  completeRequest(record: RequestRecord): void {
    if (record.requestId !== this.#latest) {
      this.#beforeLatest = this.#sums;
      this.#latest = record.requestId;
    }
    this.#sums = including(this.#beforeLatest, record);
    this.#entryIds[this.#sums.completedRequests - 1] = record.messageEntryId;
  }

  startTool(call: ToolCall): void {
    this.#tools.start(call, this.#clock.now());
  }

  endTool(call: Pick<ToolCall, "toolCallId" | "requestId">, isError: boolean): void {
    if (!this.#tools.end(call, isError, this.#clock.now())) this.markIncomplete();
  }

  view(state: RunRecord["state"] = "running", aborted = false): RunRecord {
    const now = this.#clock.now();
    const ended = state !== "running";
    const { coverage, samplesComplete, completedRequests, ...sums } = this.#sums;
    const messageEntryIds = ended ? this.#entryIds.filter(Boolean) : [];
    const requestCount = this.#requestIds.length;
    return {
      schemaVersion: 2,
      runId: this.id,
      state,
      timingBasis: this.#start === null ? "unavailable" : "agent_start",
      startedAt: this.#startedAt,
      endedAt: ended ? this.#clock.date() : null,
      elapsedMs: since(this.#start, now),
      ...this.#arrivals.timing(this.#start),
      loops: this.#loops,
      listsComplete: ended,
      requestCount,
      toolCount: this.#tools.count,
      requestIds: ended ? [...this.#requestIds] : [],
      messageEntryIds,
      completedRequests,
      pendingRequests: requestCount - completedRequests,
      ...sums,
      reasoningUnknownOrZeroRequests: completedRequests - sums.positiveReasoningBreakdowns,
      eligibleRequests: coverage.requests,
      coveredOutputTokens: coverage.outputTokens,
      coveredRequestMs: coverage.requestMs,
      coveredStreamMs: coverage.streamMs,
      effectiveTps: state !== "interrupted" && coverage.requests === requestCount ? coverage.rate : null,
      throughputBasis: THROUGHPUT_BASIS,
      toolWallMs: this.#tools.busyMs(now),
      tools: ended ? this.#tools.timings(this.#start, now) : [],
      aborted,
      recordingComplete:
        this.#complete &&
        (!ended || (samplesComplete && !this.#tools.running && messageEntryIds.length === requestCount)),
    };
  }
}
