import { COMPLETE_STOPS, MIN_UNSPLIT_MS } from "../contract/observation.ts";
import { isCount, isMeasure, perSecond } from "../numbers.ts";
import { delayedReasoning, HELD_MS, MIN_DECODE_MS, type Measurement } from "./request-meter.ts";

export type Decoded = readonly [tokens: number, ms: number] | null;

interface Output {
  readonly stopReason: string;
  readonly usage: { readonly output: number; readonly reasoning?: number };
}

/** A server's own decode clock has no delivery burst. Older records have neither a split nor a server clock. */
export function decoded(
  { stopReason, usage }: Output,
  ttftMs: number | null,
  streamMs: number | null,
  hidden: number,
  source: Measurement | "server" | "legacy",
): Decoded {
  if (!COMPLETE_STOPS.has(stopReason) || !isMeasure(streamMs)) return null;
  const { output, reasoning = 0 } = usage ?? {};
  if (!isCount(output) || !isCount(reasoning) || reasoning > output || !isCount(hidden) || hidden > reasoning)
    return null;
  const tokens = output - hidden;
  if (tokens === 0) return null;
  if (source === "server") return streamMs >= MIN_DECODE_MS ? [tokens, streamMs] : null;
  if (!hidden && delayedReasoning(ttftMs, streamMs, reasoning, output)) return null;
  if (source === "legacy") return streamMs >= MIN_UNSPLIT_MS ? [tokens, streamMs] : null;
  const { observedTokens, heldTokens } = source;
  const ms = streamMs - HELD_MS;
  if (ms < MIN_DECODE_MS || heldTokens >= observedTokens) return null;
  return [tokens * ((observedTokens - heldTokens) / observedTokens), ms];
}

export function effectiveRate({ decoded }: { decoded: Decoded }): number | null {
  return decoded ? perSecond(...decoded) : null;
}

/** Aggregate the measured intervals, not the per-reply rates. An unrated reply contributes neither time nor tokens. */
export class Coverage {
  requests = 0;
  outputTokens = 0;
  streamMs = 0;

  add(decoded: Decoded): void {
    if (!decoded) return;
    this.requests++;
    this.outputTokens += decoded[0];
    this.streamMs += decoded[1];
  }

  get rate(): number | null {
    return perSecond(this.outputTokens, this.streamMs);
  }
}
