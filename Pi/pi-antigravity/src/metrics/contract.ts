// What pi-metrics reads: the names and shapes here are its contract, not this package's to change.

export const PI_METRICS_CAPABILITIES = "orbit.pi-metrics.capabilities";
export const PI_METRICS_CAPABILITIES_REQUEST = "orbit.pi-metrics.capabilities.request";
export const PI_METRICS_CAPABILITIES_CONTRACT = "orbit.pi-metrics.capabilities.v1";
export const PI_METRICS_AGENT_EVENT = "orbit.pi-metrics.agent.v1";
export const PI_METRICS_AGENT_EVENT_V2 = "orbit.pi-metrics.agent.v2";
export const PI_METRICS_QUOTA_EVENT = "orbit.pi-metrics.quota.v1";
export const PI_METRICS_USAGE_CONTRACT = "orbit.pi-metrics.usage.v1";

export interface OrbitUsagePart {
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
export interface OrbitUsageMarker {
  contract: typeof PI_METRICS_USAGE_CONTRACT;
  kind: "exact" | "synthetic";
  /** Together they are the usage of the reply. */
  parts?: OrbitUsagePart[];
}

export interface ProviderTiming {
  ttftMs?: number;
  streamMs?: number;
}

/** Fields of the first contract; pi-metrics refuses an observation with any other. */
export const V1_FIELDS = [
  "source",
  "agentId",
  "requestId",
  "sessionId",
  "anchorId",
  "toolCallId",
  "sequence",
  "state",
  "provider",
  "model",
  "timingBasis",
  "elapsedMs",
  "ttftMs",
  "responseMs",
  "outputTokens",
  "reasoningTokens",
  "stopReason",
] as const satisfies readonly (keyof AgentObservationV2)[];

/** A step of a model that no reply of Pi carries. */
export interface AgentObservationV2 {
  version: 2;
  source: string;
  agentId: string;
  requestId: string;
  sessionId: string;
  anchorId: string;
  toolCallId: string | null;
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
  mode: "swarm" | "boost" | "teamwork" | "subagent" | "workflow" | "background";
  parentAgentId: string | null;
  childSessionId: string | null;
  childSessionFile: string | null;
  inputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  cacheWrite1hTokens: number | null;
  imageOutputTokens: number | null;
  costUsd: number | null;
  contextTokens: number | null;
  contextWindow: number | null;
}

interface QuotaObservationBucket {
  id: string;
  window: string | null;
  remainingFraction: number | null;
  resetAt: string | null;
}

export interface QuotaObservation {
  version: 1;
  source: string;
  sessionId: string;
  provider: string;
  observedAt: string;
  /** `models` are the ones in Pi that the group's limits are for, when AGY names them. */
  groups: { name: string; models?: string[]; buckets: QuotaObservationBucket[] }[];
}
