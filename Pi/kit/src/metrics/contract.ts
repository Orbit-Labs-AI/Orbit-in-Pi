/** Session bus and journal entries shared by Pi Metrics and its producers. */
export const CAPABILITIES = "orbit.pi-metrics.capabilities";
export const CAPABILITIES_REQUEST = `${CAPABILITIES}.request`;
export const CAPABILITIES_CONTRACT = `${CAPABILITIES}.v1`;
export const AGENT_EVENT = "orbit.pi-metrics.agent.v1";
export const AGENT_EVENT_V2 = "orbit.pi-metrics.agent.v2";
export const QUOTA_EVENT = "orbit.pi-metrics.quota.v1";
export const USAGE_MARKER = "orbit.pi-metrics.usage.v1";
export const MAX_USAGE_PARTS = 64;

export const AGENT_MODES = [
  "main",
  "workflow",
  "ultra",
  "swarm",
  "boost",
  "teamwork",
  "orchestrator",
  "subagent",
  "codemode",
  "background",
  "translator",
] as const;
export type AgentMode = (typeof AGENT_MODES)[number];

export interface AgentTarget {
  sessionId: string;
  anchorId: string;
  toolCallId: string | null;
}

export interface ObservedRequest extends AgentTarget {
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

/** One model's share of a reply that several models made, as its producer reports it. */
export interface UsagePart {
  provider: string;
  model: string;
  role: string | null;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
  costUsd: number | null;
}

/** Whether the usage of a reply is billed, or only says how full the context is. */
export interface UsageMarker {
  contract: typeof USAGE_MARKER;
  kind: "exact" | "synthetic";
  /** Together they are the usage of the reply. */
  parts?: UsagePart[];
}

export interface QuotaBucket {
  id: string;
  window: string | null;
  remainingFraction: number | null;
  resetAt: string | null;
}

export interface QuotaGroup {
  name: string;
  models?: string[];
  buckets: QuotaBucket[];
}

export interface QuotaReport {
  version: 1;
  source: string;
  sessionId: string;
  provider: string;
  observedAt: string;
  groups: QuotaGroup[];
}
