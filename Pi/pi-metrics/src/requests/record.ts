import type { AssistantMessage, Usage } from "@earendil-works/pi-ai";
import type { ContextUsage } from "@earendil-works/pi-coding-agent";
import { isRecord } from "../kit/json.ts";
import { isAmount, positive } from "../numbers.ts";
import { isPlaceholder, replyBilling } from "../usage/billing.ts";
import type { PriceCatalog } from "../usage/catalog.ts";
import { cleanUsage, pricedUsage } from "../usage/cost.ts";
import { cleanContext, type Totals } from "../usage/totals.ts";
import type { Measurement, Timing } from "./request-meter.ts";
import type { RunRecord } from "./run-record.ts";
import {
  effectiveRate,
  rateUnavailable,
  THROUGHPUT_BASIS,
  type RatedReply,
  type RateUnavailable,
} from "./throughput.ts";

/** Quicker than this, a reply that came in one piece was delivered from a buffer, not decoded. */
const BURST_MS = 25;

type RecordedTotals = Pick<Totals, "input" | "output" | "cacheRead" | "cacheWrite" | "cost" | "equivalentCost">;

interface RecordBase extends Timing {
  messageEntryId: string;
  provider: string;
  api: string;
  model: string;
  responseModel?: string;
  stopReason: string;
  providerDurationMs: number | null;
  outputTps: number | null;
  usage: Usage;
  context: ContextUsage | null;
  sessionTotals: RecordedTotals;
}

interface RequestRecordV1 extends RecordBase {
  schemaVersion: 1;
  run?: undefined;
}

export interface RequestIdentity {
  requestId: string;
  runId: string | null;
  requestIndex: number;
  requestStartOffsetMs: number | null;
}

export interface RequestRecord extends RecordBase, RequestIdentity, Omit<Measurement, "reasoningLeadShare"> {
  schemaVersion: 2;
  throughputBasis: string;
  rateUnavailable: RateUnavailable | null;
  /** Zero may mean that the provider does not break its output down. */
  reasoningTokens: number | null;
  reasoningBreakdown: "positive" | "zero-or-unreported";
  /** Reasoning decoded before the first observed token; null when unknown. */
  hiddenReasoningTokens: number | null;
  hiddenReasoningMs: null;
  sampleChunks: number;
  samplesComplete: boolean;
  run: RunRecord | null;
}

export type StoredRequest = RequestRecord | RequestRecordV1;

function recordedTotals({ input, output, cacheRead, cacheWrite, cost, equivalentCost }: Totals): RecordedTotals {
  return { input, output, cacheRead, cacheWrite, cost, ...(equivalentCost ? { equivalentCost } : {}) };
}

interface ReplyTiming {
  readonly ttftMs: number | null;
  readonly streamMs: number | null;
  readonly unknown: boolean;
}

/** What Antigravity adds to its messages about the stream it buffered. */
function providerTiming(message: AssistantMessage): { ttftMs: number | null; streamMs: number | null } {
  const { providerTiming: timing } = message as { providerTiming?: unknown };
  return isRecord(timing)
    ? { ttftMs: positive(timing.ttftMs), streamMs: positive(timing.streamMs) }
    : { ttftMs: null, streamMs: null };
}

/** A burst has no decode time of its own: it is the provider's when that reports a real one, and unknown otherwise. */
function replyTiming(
  { ttftMs, streamMs, responseMs, deltaCount }: Measurement,
  message: AssistantMessage,
): ReplyTiming {
  if (deltaCount !== 1 || streamMs === null || streamMs >= BURST_MS) return { ttftMs, streamMs, unknown: false };
  const provider = providerTiming(message);
  if (provider.streamMs === null || provider.streamMs < BURST_MS) return { ttftMs, streamMs, unknown: true };
  const whole = responseMs ?? (isAmount(message.durationMs) ? message.durationMs : Infinity);
  const fits = provider.ttftMs !== null && provider.ttftMs <= whole;
  return { ttftMs: fits ? provider.ttftMs : ttftMs, streamMs: provider.streamMs, unknown: false };
}

interface RecordInput {
  readonly measured: Measurement;
  readonly message: AssistantMessage;
  /** Empty until Pi has stored the reply. */
  readonly messageEntryId: string;
  readonly identity: RequestIdentity;
  readonly context: ContextUsage | null;
  readonly totals: Totals;
  readonly catalog: PriceCatalog;
}

/** Without the text, the arguments or anything else of the reply but its numbers. */
export function requestRecord(input: RecordInput): RequestRecord {
  const { measured, message, messageEntryId, identity, catalog } = input;
  const { reasoningLeadShare, ...observed } = measured;
  const { usage, stopReason, responseModel, durationMs } = message;
  const { ttftMs, streamMs, unknown } = replyTiming(measured, message);
  const reasoning = isAmount(usage?.reasoning) ? usage.reasoning : null;
  const hiddenReasoningTokens = reasoning ? Math.round(reasoning * reasoningLeadShare) : null;
  const rated: RatedReply = {
    stopReason,
    usage,
    streamMs,
    hiddenReasoningTokens,
    ...(unknown ? { rateUnavailable: "unknown-stream-duration" } : {}),
  };
  return {
    ...observed,
    ...identity,
    ttftMs,
    streamMs,
    schemaVersion: 2,
    messageEntryId,
    provider: message.provider,
    api: message.api,
    model: message.model,
    stopReason,
    ...(responseModel ? { responseModel } : {}),
    providerDurationMs: isAmount(durationMs) ? durationMs : null,
    outputTps: effectiveRate(rated),
    throughputBasis: THROUGHPUT_BASIS,
    rateUnavailable: rateUnavailable(rated),
    reasoningTokens: reasoning,
    reasoningBreakdown: reasoning ? "positive" : "zero-or-unreported",
    hiddenReasoningTokens,
    hiddenReasoningMs: null,
    usage: isPlaceholder(message) ? cleanUsage(usage) : pricedUsage(usage, replyBilling(message), catalog).usage,
    context: cleanContext(input.context),
    sessionTotals: recordedTotals(input.totals),
    sampleChunks: 0,
    samplesComplete: true,
    run: null,
  };
}
