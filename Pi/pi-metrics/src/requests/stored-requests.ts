import type { CustomEntry } from "@earendil-works/pi-coding-agent";
import { ENTRY } from "../contract/entries.ts";
import { holds, isBoolean, isString, listOf, oneOf, orNull, type Check } from "../contract/shape.ts";
import { isRecord } from "../kit/json.ts";
import { isAmount, isCount } from "../numbers.ts";
import type { RequestRecord, StoredRequest } from "./record.ts";
import type { RunRecord } from "./run-record.ts";
import { Coverage, effectiveRate, THROUGHPUT_BASIS } from "./throughput.ts";

/** Bases of earlier releases. The first counted hidden reasoning (to 0.0.16), the second also the wait for the first token. */
const REPORTED_STREAM_BASIS = "reported_output_tokens/observed_stream_elapsed_seconds";
const FULL_REQUEST_BASIS = "reported_output_tokens/full_request_elapsed_seconds";

const amountOrNull = orNull(isAmount);
const isBasis = oneOf([THROUGHPUT_BASIS, REPORTED_STREAM_BASIS, FULL_REQUEST_BASIS]);

const RUN: Readonly<Partial<Record<keyof RunRecord, Check>>> = {
  schemaVersion: oneOf([2]),
  runId: isString,
  state: oneOf(["running", "settled", "interrupted"]),
  throughputBasis: isBasis,
  requestIds: listOf(isString),
  messageEntryIds: listOf(isString),
  listsComplete: isBoolean,
  recordingComplete: isBoolean,
  elapsedMs: amountOrNull,
  ttftMs: amountOrNull,
  firstTextMs: amountOrNull,
  firstThinkingMs: amountOrNull,
  firstToolCallMs: amountOrNull,
  effectiveTps: amountOrNull,
  requestCount: isAmount,
  toolCount: isAmount,
  completedRequests: isAmount,
  pendingRequests: isAmount,
  eligibleRequests: isAmount,
  reportedOutputTokens: isAmount,
  coveredRequestMs: isAmount,
  coveredOutputTokens: isAmount,
  measuredRequestMs: isAmount,
  knownReasoningTokens: isAmount,
  positiveReasoningBreakdowns: isAmount,
  reasoningUnknownOrZeroRequests: isAmount,
  toolWallMs: isAmount,
};
const REQUEST: Readonly<Partial<Record<keyof RequestRecord, Check>>> = {
  messageEntryId: isString,
  provider: isString,
  api: isString,
  model: isString,
  stopReason: isString,
  responseModel: (value) => value === undefined || isString(value),
  ttftMs: amountOrNull,
  firstTextMs: amountOrNull,
  responseMs: amountOrNull,
  streamMs: amountOrNull,
  outputTps: amountOrNull,
  liveTps: amountOrNull,
  rateUnavailable: (value) => value == null || isString(value),
  hiddenReasoningTokens: (value) => value == null || isCount(value),
  charactersByKind: (value) => value == null || (isRecord(value) && isCount(value.thinking)),
  usage: (value) =>
    isRecord(value) &&
    (value.reasoning === undefined || isCount(value.reasoning)) &&
    holds(value, { input: isAmount, output: isCount, cacheRead: isAmount, cacheWrite: isAmount }),
};
const REQUEST_V2: typeof REQUEST = {
  requestId: isString,
  runId: orNull(isString),
  run: orNull((value) => isRun(value)),
  throughputBasis: isBasis,
};

function isRun(value: unknown): value is RunRecord {
  if (!isRecord(value) || !holds(value, RUN)) return false;
  return value.throughputBasis === FULL_REQUEST_BASIS || isAmount(value.coveredStreamMs);
}

function isRequest(value: unknown): value is StoredRequest {
  if (!isRecord(value) || !holds(value, REQUEST)) return false;
  if (value.schemaVersion === 1) return value.run == null;
  return value.schemaVersion === 2 && holds(value, REQUEST_V2);
}

/** The activity a trace carries. Traces of the first two kinds were only written up to 0.0.21. */
function tracedRun(trace: unknown): unknown {
  if (!isRecord(trace)) return undefined;
  if (trace.kind === "first_observation" || trace.kind === "request_interrupted") return trace.run;
  return trace.kind === "response_checkpoint" && isRequest(trace.record) ? trace.record.run : undefined;
}

/** A run of an earlier release with its rates taken from the stream, as far as its requests are still known. */
function onStreamBasis(run: RunRecord, ofRun: readonly RequestRecord[]): RunRecord {
  if (run.throughputBasis === THROUGHPUT_BASIS) return run;
  const listed = new Set(run.messageEntryIds);
  const requests = run.listsComplete ? ofRun.filter(({ messageEntryId }) => listed.has(messageEntryId)) : ofRun;
  const coverage = Coverage.of(requests);
  const whole =
    run.pendingRequests === 0 && requests.length === run.completedRequests && coverage.requests === run.requestCount;
  return {
    ...run,
    eligibleRequests: coverage.requests,
    coveredOutputTokens: coverage.outputTokens,
    coveredRequestMs: coverage.requestMs,
    coveredStreamMs: coverage.streamMs,
    effectiveTps: whole ? coverage.rate : null,
    throughputBasis: THROUGHPUT_BASIS,
  };
}

/** The requests and activities stored on a branch. Read its entries in order: a later record replaces an earlier one. */
export class StoredRequests {
  readonly #replies: ReadonlySet<string>;
  readonly #records = new Map<string, StoredRequest>();
  readonly #runs = new Map<string, RunRecord>();

  /** `replies` are the ids of the assistant messages on the branch; a record of another one was forked away. */
  constructor(replies: ReadonlySet<string>) {
    this.#replies = replies;
  }

  read({ customType, data }: Pick<CustomEntry, "customType" | "data">): void {
    if (customType === ENTRY.request || customType === ENTRY.requestV1) {
      if (!isRequest(data) || !this.#replies.has(data.messageEntryId)) return;
      this.#records.set(data.messageEntryId, data);
      if (data.run) this.#keepRun(data.run);
      return;
    }
    const run = customType === ENTRY.trace ? tracedRun(data) : data;
    if ((customType === ENTRY.trace || customType === ENTRY.run) && isRun(run)) this.#keepRun(run);
  }

  get records(): StoredRequest[] {
    return [...this.#records.values()];
  }

  get runs(): RunRecord[] {
    const records = this.records.filter((record): record is RequestRecord => record.schemaVersion === 2);
    const byRun = Map.groupBy(records, ({ runId }) => runId);
    return [...this.#runs.values()].map((stored) => {
      const run = onStreamBasis(stored, byRun.get(stored.runId) ?? []);
      return run.state === "interrupted" ? { ...run, effectiveTps: null } : run;
    });
  }

  /** The last rate that was certain while these requests ran: a later one that failed does not take it back. */
  get lastRate(): number | null {
    let last: number | null = null;
    const runs = new Map<string, { requests: number; coverage: Coverage }>();
    for (const record of this.#records.values()) {
      if (record.schemaVersion === 1 || record.runId === null) {
        last = effectiveRate(record) ?? last;
        continue;
      }
      const run = runs.get(record.runId) ?? { requests: 0, coverage: new Coverage() };
      runs.set(record.runId, run);
      run.requests++;
      run.coverage.add(record);
      const expected = record.run?.requestCount ?? record.requestIndex;
      if (run.requests === expected && run.coverage.requests === expected && record.run?.state !== "interrupted")
        last = run.coverage.rate ?? last;
    }
    return last;
  }

  #keepRun(run: RunRecord): void {
    // A start without a request can stand before a user message that was forked away.
    const begun = run.state !== "running" || run.requestCount > 0;
    if (begun && run.messageEntryIds.every((id) => this.#replies.has(id))) this.#runs.set(run.runId, run);
  }
}
