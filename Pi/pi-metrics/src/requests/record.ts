import type { AssistantMessage } from "@earendil-works/pi-ai";
import { isRecord } from "../kit/json.ts";
import { isCount, positive } from "../numbers.ts";
import { isPlaceholder } from "../usage/billing.ts";
import { cacheHit } from "../usage/totals.ts";
import { MIN_DECODE_MS, type Measurement } from "./request-meter.ts";
import { decoded, type Decoded } from "./throughput.ts";

/** Only the facts the reply itself cannot give us on resume. */
export interface RequestTiming {
  readonly reply: string;
  readonly run: string | null;
  readonly ttftMs: number | null;
  readonly streamMs: number | null;
  readonly decoded: Decoded;
}

export interface RequestRecord extends RequestTiming {
  readonly provider: string;
  readonly model: string;
  readonly responseModel?: string;
  readonly stopReason: string;
  readonly cached: boolean;
  readonly pendingHit: number | null;
}

export function requestRecord(timing: RequestTiming, message: AssistantMessage): RequestRecord {
  const { provider, model, responseModel, stopReason, usage } = message;
  return {
    ...timing,
    provider,
    model,
    ...(responseModel ? { responseModel } : {}),
    stopReason,
    cached: usage?.cacheRead > 0,
    pendingHit: !timing.reply && usage && !isPlaceholder(message) ? cacheHit(usage) : null,
  };
}

const ms = (value: number | null): number | null => (value === null ? null : Math.round(value));

export function requestTiming(
  measured: Measurement,
  message: AssistantMessage,
  reply: string,
  run: string | null,
): RequestTiming {
  const { providerTiming } = message as { providerTiming?: unknown };
  const server = isRecord(providerTiming) ? providerTiming : undefined;
  const duration = positive(server?.streamMs);
  const timed = duration !== null && duration >= MIN_DECODE_MS;
  const first = timed ? positive(server?.ttftMs) : null;
  const ttftMs = ms(first !== null && first <= (measured.responseMs ?? Infinity) ? first : measured.ttftMs);
  const streamMs = ms(timed ? duration : measured.streamMs);
  const reasoning = message.usage?.reasoning;
  const hidden = isCount(reasoning) ? Math.round(reasoning * measured.reasoningLeadShare) : 0;
  const window = isPlaceholder(message)
    ? null
    : decoded(message, measured.ttftMs, timed ? duration : measured.streamMs, hidden, timed ? "server" : measured);
  return { reply, run, ttftMs, streamMs, decoded: window && [window[0], Math.round(window[1])] };
}
