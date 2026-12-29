import type { AgentObservationV2 } from "../kit/metrics/contract.ts";
import { canonicalResponseModelSlug, resolveModelMetadata } from "../models/pricing.ts";
import type { StepTelemetry } from "../telemetry/types.ts";

/** An identifier pi-metrics takes, made from text of AGY's. */
function sanitizeIdentifier(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^\p{L}\p{N}._:/@+-]+/gu, "-")
    .replace(/^[^\p{L}\p{N}]+/u, "")
    .slice(0, 256);
  return cleaned || fallback;
}

export interface StepOrigin {
  readonly source: string;
  readonly mode: AgentObservationV2["mode"];
  readonly agentId: string;
  readonly parentAgentId: string | null;
  readonly conversationId: string;
  readonly provider: string;
  /** Its model, for a step that does not name one. */
  readonly model?: string;
}

export interface ObservationTarget {
  readonly sessionId: string;
  readonly anchorId: string;
}

const rounded = (value: number, digits: number): number => Number(value.toFixed(digits));
const tokens = (count: number): number => Math.max(0, Math.trunc(count));

/** Both times or none: half a measurement would look like a fast answer. */
function timing({
  ttftMs,
  streamMs,
}: StepTelemetry): Pick<AgentObservationV2, "timingBasis" | "elapsedMs" | "ttftMs" | "responseMs"> {
  const known = [ttftMs, streamMs].every((value) => value !== null && Number.isFinite(value) && value >= 0);
  if (!known) return { timingBasis: "unavailable", elapsedMs: null, ttftMs: null, responseMs: null };
  const responseMs = rounded((ttftMs ?? 0) + (streamMs ?? 0), 3);
  return {
    timingBasis: "external_request_start",
    elapsedMs: responseMs,
    ttftMs: rounded(ttftMs ?? 0, 3),
    responseMs,
  };
}

/** A finished step that no reply of Pi carries. Its request id stays the same however often it is read. */
export function stepObservation(
  step: StepTelemetry,
  origin: StepOrigin,
  { sessionId, anchorId }: ObservationTarget,
): AgentObservationV2 {
  const { modelLabel, modelEnum, cost } = step;
  const slug = step.modelSlug || origin.model || "";
  const model = slug && canonicalResponseModelSlug(slug, { modelLabel, modelEnum });
  const outputTokens = tokens(step.outputTokens);
  return {
    version: 2,
    source: origin.source,
    agentId: sanitizeIdentifier(origin.agentId, "agent"),
    requestId: sanitizeIdentifier(`${origin.conversationId}:${step.stepIdx}`, `step-${step.stepIdx}`),
    sessionId: sanitizeIdentifier(sessionId, "session"),
    anchorId: sanitizeIdentifier(anchorId, "anchor"),
    toolCallId: null,
    sequence: 1,
    state: "complete",
    provider: origin.provider,
    model: model ? sanitizeIdentifier(model, "unknown") : null,
    ...timing(step),
    outputTokens,
    reasoningTokens: Math.min(tokens(step.reasoningTokens), outputTokens),
    stopReason: "stop",
    mode: origin.mode,
    parentAgentId: origin.parentAgentId === null ? null : sanitizeIdentifier(origin.parentAgentId, "agent"),
    childSessionId: sanitizeIdentifier(origin.conversationId, "conversation"),
    childSessionFile: null,
    inputTokens: tokens(step.inputTokens),
    cacheReadTokens: tokens(step.cacheReadTokens),
    cacheWriteTokens: tokens(step.cacheWriteTokens),
    cacheWrite1hTokens: null,
    imageOutputTokens: null,
    costUsd: Number.isFinite(cost.total) && cost.total >= 0 ? rounded(cost.total, 9) : null,
    contextTokens: tokens(step.totalTokens),
    contextWindow: Math.max(1, Math.trunc(resolveModelMetadata(slug, { modelLabel, modelEnum }).contextWindow)),
  };
}
