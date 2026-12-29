import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { ENTRY } from "../contract/entries.ts";
import { COMPLETE_STOPS } from "../contract/observation.ts";
import { isRecord, type JsonRecord } from "../kit/json.ts";
import { isCount, isMeasure } from "../numbers.ts";
import { isPlaceholder } from "../usage/billing.ts";
import { requestRecord, type RequestRecord, type RequestTiming } from "./record.ts";
import { MIN_DECODE_MS } from "./request-meter.ts";
import { finishedRun, type RunRecord, type RunSummary } from "./run-record.ts";
import { Coverage, decoded, type Decoded } from "./throughput.ts";

const duration = (value: unknown): value is number | null => value === null || isMeasure(value);

function measured(data: JsonRecord, message: AssistantMessage): RequestTiming | undefined {
  const { reply, run, ttftMs, streamMs, decoded: window } = data;
  if (typeof reply !== "string" || typeof run !== "string" || !duration(ttftMs) || !duration(streamMs)) return;
  let measured: Decoded = null;
  if (Array.isArray(window) && window.length === 2) {
    const [tokens, ms] = window;
    if (
      isMeasure(tokens) &&
      tokens > 0 &&
      isCount(ms) &&
      ms >= MIN_DECODE_MS &&
      streamMs !== null &&
      ms <= streamMs &&
      tokens <= message.usage?.output
    )
      measured = [tokens, ms];
  }
  return { reply, run, ttftMs, streamMs, decoded: measured };
}

/** Older entries held a copy of the message and sometimes a running activity. Never reuse their cached rates. */
function legacy(data: JsonRecord): RequestTiming | undefined {
  const { schemaVersion, messageEntryId: reply, runId, ttftMs, streamMs, usage, stopReason, charactersByKind } = data;
  if (schemaVersion !== 2 && !(schemaVersion === 1 && data.run == null)) return;
  if (
    typeof reply !== "string" ||
    !duration(ttftMs) ||
    !duration(streamMs) ||
    !isRecord(usage) ||
    typeof stopReason !== "string"
  )
    return;
  const { output, reasoning = 0 } = usage;
  if (!isCount(output) || !isCount(reasoning)) return;
  if (charactersByKind != null && (!isRecord(charactersByKind) || !isCount(charactersByKind.thinking))) return;
  const hidden =
    data.hiddenReasoningTokens === undefined && charactersByKind?.thinking === 0
      ? reasoning
      : (data.hiddenReasoningTokens ?? 0);
  const window =
    isCount(hidden) && !data.rateUnavailable
      ? decoded({ usage: { output, reasoning }, stopReason }, ttftMs, streamMs, hidden, "legacy")
      : null;
  return { reply, run: typeof runId === "string" ? runId : null, ttftMs, streamMs, decoded: window };
}

function activity(data: JsonRecord): RunSummary | undefined {
  const { run, ttftMs, toolMs, aborted } = data;
  if (
    typeof run !== "string" ||
    !duration(ttftMs) ||
    !isMeasure(toolMs) ||
    !(aborted === null || typeof aborted === "boolean")
  )
    return;
  return { run, ttftMs, toolMs, aborted };
}

/**
 * Only the active branch counts. A later record for a reply or activity replaces an earlier one. What is about a reply
 * stands behind it, which is another branch once the user went back to that reply: it goes with the reply all the same.
 */
export class StoredRequests {
  readonly #replies = new Map<string, AssistantMessage>();
  readonly #records = new Map<string, RequestRecord>();
  readonly #runs = new Map<string, RunSummary>();
  /** Activities with a reply on another branch: their summary is not about this one. */
  readonly #cut = new Set<string>();

  read(entry: SessionEntry, isOnBranch = true): void {
    if (isOnBranch && entry.type === "message" && entry.message.role === "assistant")
      this.#replies.set(entry.id, entry.message);
    if (entry.type !== "custom" || !isRecord(entry.data)) return;
    const { customType, data } = entry;
    if (customType === ENTRY.run) {
      const summary = activity(data);
      if (summary && (isOnBranch || (this.#runs.has(summary.run) && !this.#cut.has(summary.run))))
        this.#runs.set(summary.run, summary);
      return;
    }
    if (customType === ENTRY.runV2) return this.#legacyRun(data);
    if (customType === ENTRY.trace) {
      if (data.kind === "first_observation" || data.kind === "request_interrupted") this.#legacyRun(data.run);
      if (data.kind === "response_checkpoint" && isRecord(data.record)) this.#legacyRun(data.record.run);
      return;
    }
    const modern = customType === ENTRY.request;
    if (!modern && customType !== ENTRY.requestV2 && customType !== ENTRY.requestV1) return;
    const id = modern ? data.reply : data.messageEntryId;
    const message = typeof id === "string" ? this.#replies.get(id) : undefined;
    if (!message) {
      if (modern && typeof data.run === "string") this.#cut.add(data.run);
      return;
    }
    const timing = modern ? measured(data, message) : legacy(data);
    if (!timing) return;
    const valid = COMPLETE_STOPS.has(message.stopReason) && !isPlaceholder(message);
    this.#records.set(timing.reply, requestRecord(valid ? timing : { ...timing, decoded: null }, message));
    if (!modern) this.#legacyRun(data.run);
    // A killed Pi or a fork can leave just the replies, without the activity's final entry.
    const { run } = timing;
    if (run !== null && !this.#runs.has(run)) this.#runs.set(run, { run, ttftMs: null, toolMs: 0, aborted: null });
  }

  get records(): Iterable<RequestRecord> {
    return this.#records.values();
  }

  get runs(): RunRecord[] {
    const rates = new Map<string, Coverage>();
    for (const { run, decoded } of this.records) {
      if (run === null || !decoded) continue;
      const coverage = rates.get(run) ?? new Coverage();
      coverage.add(decoded);
      rates.set(run, coverage);
    }
    return Array.from(this.#runs.values(), (summary) => finishedRun(summary, rates.get(summary.run)?.rate ?? null));
  }

  #legacyRun(value: unknown): void {
    if (!isRecord(value)) return;
    const { runId: run, state, ttftMs, toolWallMs: toolMs, messageEntryIds, requestCount } = value;
    if (typeof run !== "string" || !duration(ttftMs) || !isMeasure(toolMs)) return;
    if (
      state !== "settled" &&
      state !== "interrupted" &&
      !(state === "running" && isCount(requestCount) && requestCount > 0)
    )
      return;
    if (!Array.isArray(messageEntryIds) || !messageEntryIds.every((id) => this.#replies.has(id))) return;
    this.#runs.set(run, { run, ttftMs, toolMs, aborted: state === "settled" ? value.aborted === true : null });
  }
}
