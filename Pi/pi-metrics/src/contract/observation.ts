import { isRecord } from "../kit/json.ts";
import { isCount, isMeasure, perSecond } from "../numbers.ts";
import { isBoolean, matching, oneOf, orNull, Shape, type Check } from "./shape.ts";

/** The ways an agent runs, with the names they are listed under and in that order. */
export const MODE_LABELS = {
  main: "Main",
  workflow: "Workflow",
  ultra: "Ultra",
  swarm: "Swarm",
  boost: "Boost",
  teamwork: "Teamwork",
  orchestrator: "Orchestrator",
  subagent: "Subagents",
  codemode: "Codemode",
  background: "Background",
  translator: "Translator",
} as const;

export type AgentMode = keyof typeof MODE_LABELS;

export const AGENT_MODES = Object.keys(MODE_LABELS) as readonly AgentMode[];

/** The first pattern that a tool's name, a usage kind or a source fits decides its mode. */
const MODE_PATTERNS: readonly (readonly [AgentMode, RegExp])[] = [
  ["main", /^main$/],
  ["workflow", /workflow|^(?:dag|pipeline)$|_flow$/],
  ["ultra", /^ultra(?:$|[_-])|ultraplan/],
  ["swarm", /swarm|^hive$/],
  ["boost", /^boost(?:$|[_-])|_boost$/],
  ["teamwork", /teamwork|teammate|^team(?:$|[_-])/],
  ["orchestrator", /orchestrat|workbench|^(?:coordinator|dispatcher)$/],
  ["codemode", /codemode|^models\./],
  ["translator", /translator/],
  ["background", /background|^task_|^bg$/],
  ["subagent", /subagent|spawn_agent|^(?:single|parallel|chain|agent|delegate|mcp__exa__agent_run)$/],
];

export function namedMode(name: string | null | undefined): AgentMode | undefined {
  const hint = name?.trim().toLowerCase();
  return hint ? MODE_PATTERNS.find(([, pattern]) => pattern.test(hint))?.[0] : undefined;
}

export function modeOf(name: string | null | undefined, fallback: AgentMode = "subagent"): AgentMode {
  return namedMode(name) ?? fallback;
}

/** The channels agents report on, which are also the types of the entries that keep their reports. */
export const AGENT_EVENT = "orbit.pi-metrics.agent.v1";
export const AGENT_EVENT_V2 = "orbit.pi-metrics.agent.v2";

export interface AgentTarget {
  sessionId: string;
  anchorId: string;
  toolCallId: string | null;
}

interface ObservedRequest extends AgentTarget {
  source: string;
  agentId: string;
  requestId: string;
  sequence: number;
  state: "running" | "complete" | "interrupted";
  provider: string | null;
  model: string | null;
  timingBasis: "context_with_system" | "external_request_start" | "unavailable";
  elapsedMs: number | null;
  ttftMs: number | null;
  responseMs: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  stopReason: "stop" | "length" | "toolUse" | "error" | "aborted" | "deferred" | null;
  /** False when the reasoning came before the first token the observer saw; superseded by the count below. */
  reasoningStreamed?: boolean | null;
  hiddenReasoningTokens?: number | null;
}

export interface AgentObservation extends ObservedRequest {
  version: 1;
}

export interface AgentObservationV2 extends ObservedRequest {
  version: 2;
  mode: AgentMode;
  parentAgentId: string | null;
  childSessionId: string | null;
  childSessionFile: string | null;
  inputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  cacheWrite1hTokens: number | null;
  imageOutputTokens: number | null;
  costUsd: number | null;
  costFromProvider?: boolean;
  contextTokens: number | null;
  contextWindow: number | null;
}

export type AnyObservation = AgentObservation | AgentObservationV2;

// Identifiers, never text a person wrote: no spaces, no control characters.
export const isIdentifier = matching(/^[\p{L}\p{N}][\p{L}\p{N}._:/@+-]*$/u, 256) as (value: unknown) => value is string;
/** Pi joins the call and item id of a Responses call with "|" and appends "/n" for a nested one. */
export const isToolCallId = matching(/^[\p{L}\p{N}._:/@+|=-]+$/u, 1024) as (value: unknown) => value is string;
export const isSessionPath = matching(/^[^\x00-\x1f\x7f-\x9f]+$/, 1024) as (value: unknown) => value is string;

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

export function sameObservation(a: AnyObservation, b: AnyObservation): boolean {
  const [left, right] = [a, b] as unknown as Readonly<Record<string, unknown>>[];
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every((key) => left?.[key] === right?.[key]);
}

/** How a reply ends that is whole. */
export const COMPLETE_STOPS: ReadonlySet<unknown> = new Set(["stop", "length", "toolUse"]);

export function decodedStream(report: AnyObservation): { tokens: number; ms: number } | undefined {
  const { outputTokens, reasoningTokens, ttftMs, responseMs } = report;
  if (report.state !== "complete" || !COMPLETE_STOPS.has(report.stopReason)) return undefined;
  if (outputTokens === null || ttftMs === null || responseMs === null || responseMs <= ttftMs) return undefined;
  const hidden = report.hiddenReasoningTokens ?? (report.reasoningStreamed === false ? (reasoningTokens ?? 0) : 0);
  const tokens = outputTokens - hidden;
  return tokens > 0 ? { tokens, ms: responseMs - ttftMs } : undefined;
}

export function agentRate(report: AnyObservation): number | null {
  const stream = decodedStream(report);
  return stream ? perSecond(stream.tokens, stream.ms) : null;
}
