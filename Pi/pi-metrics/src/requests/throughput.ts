import type { AssistantMessage } from "@earendil-works/pi-ai";
import { COMPLETE_STOPS } from "../contract/observation.ts";
import { isAmount, perSecond } from "../numbers.ts";
import type { CharacterCounts } from "./request-meter.ts";

/** Output decoded while the reply was observed, without the reasoning decoded before it, per second of the stream. */
export const THROUGHPUT_BASIS = "decoded_output_tokens/observed_stream_elapsed_seconds";

export type RateUnavailable =
  | "incomplete-response"
  | "invalid-output-usage"
  | "missing-output-usage"
  | "hidden-output-only"
  | "unknown-stream-duration"
  | "unknown-request-duration";

export interface RatedReply {
  readonly stopReason: string;
  readonly usage: Pick<AssistantMessage["usage"], "output" | "reasoning">;
  readonly streamMs: number | null;
  /** A verdict from when the reply was recorded: its stored usage was cleaned since. */
  readonly rateUnavailable?: RateUnavailable | null;
  readonly hiddenReasoningTokens?: number | null;
  /** Absent in records of the first schema, where nobody knows whether thinking was seen. */
  readonly charactersByKind?: CharacterCounts | null;
}

/** Reasoning decoded before the first observed token, whose time belongs to TTFT and not to the stream. */
function hiddenReasoning({ hiddenReasoningTokens, usage, charactersByKind }: RatedReply): number {
  if (hiddenReasoningTokens !== undefined) return hiddenReasoningTokens ?? 0;
  return charactersByKind?.thinking === 0 && isAmount(usage.reasoning) ? usage.reasoning : 0;
}

function decodedTokens(reply: RatedReply): number {
  return reply.usage.output - hiddenReasoning(reply);
}

export function rateUnavailable(reply: RatedReply): RateUnavailable | null {
  const { stopReason, usage, streamMs, rateUnavailable: verdict } = reply;
  if (!COMPLETE_STOPS.has(stopReason)) return "incomplete-response";
  const { output, reasoning = 0 } = usage ?? {};
  if (verdict === "invalid-output-usage" || !isAmount(output) || !isAmount(reasoning) || reasoning > output)
    return "invalid-output-usage";
  const hidden = reply.hiddenReasoningTokens ?? 0;
  if (!isAmount(hidden) || hidden > reasoning) return "invalid-output-usage";
  // Pi also uses zero when the provider reported no usage.
  if (output === 0) return "missing-output-usage";
  if (decodedTokens(reply) === 0) return "hidden-output-only";
  return verdict === "unknown-stream-duration" || !isAmount(streamMs) || !streamMs ? "unknown-stream-duration" : null;
}

export function effectiveRate(reply: RatedReply): number | null {
  return rateUnavailable(reply) ? null : perSecond(decodedTokens(reply), reply.streamMs ?? 0);
}

export class Coverage {
  requests = 0;
  outputTokens = 0;
  requestMs = 0;
  streamMs = 0;

  static of(replies: Iterable<RatedReply & { readonly responseMs: number | null }>): Coverage {
    const coverage = new Coverage();
    for (const reply of replies) coverage.add(reply);
    return coverage;
  }

  add(reply: RatedReply & { readonly responseMs: number | null }): void {
    if (effectiveRate(reply) === null) return;
    this.requests++;
    this.outputTokens += decodedTokens(reply);
    this.requestMs += reply.responseMs ?? 0;
    this.streamMs += reply.streamMs ?? 0;
  }

  get rate(): number | null {
    return perSecond(this.outputTokens, this.streamMs);
  }
}
