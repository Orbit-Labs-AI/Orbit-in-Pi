import { isRecord } from "../json.ts";
import { isBoolean, isCount, isMeasure, matching, oneOf, orNull, Shape, type Check } from "../shape.ts";
import {
  AGENT_MODES,
  type AgentObservation,
  type AgentObservationV2,
  type AnyObservation,
  type ObservedRequest,
} from "./contract.ts";

// Identifiers, never text a person wrote: no spaces, no control characters.
export const isIdentifier = matching(/^[\p{L}\p{N}][\p{L}\p{N}._:/@+-]*$/u, 256);
/** Pi joins the call and item id of a Responses call with "|" and appends "/n" for a nested one. */
export const isToolCallId = matching(/^[\p{L}\p{N}._:/@+|=-]+$/u, 1024);
export const isSessionPath = matching(/^[^\x00-\x1f\x7f-\x9f]+$/, 1024);

const REQUEST: Readonly<Record<Exclude<keyof ObservedRequest, "reasoningStreamed" | "hiddenReasoningTokens">, Check>> =
  {
    source: isIdentifier,
    agentId: isIdentifier,
    requestId: isIdentifier,
    sessionId: isIdentifier,
    anchorId: isIdentifier,
    toolCallId: orNull(isToolCallId),
    sequence: isCount,
    state: oneOf(["running", "complete", "interrupted"]),
    provider: orNull(isIdentifier),
    model: orNull(isIdentifier),
    timingBasis: oneOf(["context_with_system", "external_request_start", "unavailable"]),
    elapsedMs: orNull(isMeasure),
    ttftMs: orNull(isMeasure),
    responseMs: orNull(isMeasure),
    outputTokens: orNull(isCount),
    reasoningTokens: orNull(isCount),
    stopReason: oneOf(["stop", "length", "toolUse", "error", "aborted", "deferred", null]),
  };
/** The original channel accepts no fields added by later releases. */
export const V1_FIELDS = Object.keys(REQUEST) as (keyof typeof REQUEST)[];
const REASONING = { reasoningStreamed: orNull(isBoolean), hiddenReasoningTokens: orNull(isCount) };

const V1 = new Shape<AgentObservation>({ required: { version: oneOf([1]), ...REQUEST }, optional: REASONING });
const V2 = new Shape<AgentObservationV2>({
  required: {
    version: oneOf([2]),
    ...REQUEST,
    mode: oneOf(AGENT_MODES),
    parentAgentId: orNull(isIdentifier),
    childSessionId: orNull(isIdentifier),
    childSessionFile: orNull(isSessionPath),
    inputTokens: orNull(isCount),
    cacheReadTokens: orNull(isCount),
    cacheWriteTokens: orNull(isCount),
    cacheWrite1hTokens: orNull(isCount),
    imageOutputTokens: orNull(isCount),
    costUsd: orNull(isMeasure),
    contextTokens: orNull(isCount),
    contextWindow: orNull(isCount),
  },
  optional: { ...REASONING, costFromProvider: isBoolean },
});

/** A part of a known whole; a part without the whole is a mistake of the sender. */
const isPart = (part: number | null | undefined, whole: number | null): boolean =>
  part === null || part === undefined || (whole !== null && part <= whole);

function timesFit({ timingBasis, elapsedMs, ttftMs, responseMs }: ObservedRequest): boolean {
  if (timingBasis === "unavailable") return elapsedMs === null && ttftMs === null && responseMs === null;
  if (elapsedMs === null || !isPart(ttftMs, elapsedMs)) return false;
  return responseMs === null || (responseMs <= elapsedMs && isPart(ttftMs, responseMs));
}

function stateFits({
  state,
  timingBasis,
  responseMs,
  outputTokens,
  reasoningTokens,
  stopReason,
}: ObservedRequest): boolean {
  if (state === "running")
    return [responseMs, outputTokens, reasoningTokens, stopReason].every((value) => value === null);
  return state !== "complete" || (stopReason !== null && (timingBasis === "unavailable" || responseMs !== null));
}

function usageFits(report: AgentObservationV2): boolean {
  const { inputTokens, cacheReadTokens, cacheWriteTokens, cacheWrite1hTokens, imageOutputTokens, costUsd } = report;
  if (!isPart(cacheWrite1hTokens, cacheWriteTokens) || !isPart(imageOutputTokens, report.outputTokens)) return false;
  if (report.costFromProvider !== undefined && costUsd === null) return false;
  const counted = [inputTokens, cacheReadTokens, cacheWriteTokens, cacheWrite1hTokens, imageOutputTokens, costUsd];
  return report.state !== "running" || counted.every((value) => value === null);
}

export function readObservation(value: unknown): AnyObservation | undefined {
  const version = isRecord(value) ? value.version : undefined;
  const report: AnyObservation | undefined = version === 2 ? V2.read(value) : V1.read(value);
  if (!report) return undefined;
  const fits =
    timesFit(report) &&
    stateFits(report) &&
    isPart(report.reasoningTokens, report.outputTokens) &&
    isPart(report.hiddenReasoningTokens, report.reasoningTokens) &&
    (report.version === 1 || usageFits(report));
  return fits ? report : undefined;
}
