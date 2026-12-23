import type { CacheStatus } from "../usage/cache-health.ts";
import type { AgentNode, CodemodeModelUsageTokens, CodemodeSpanSummary, TurnTiming, TurnTokens } from "./snapshot.ts";

export interface InspectorSection {
  kind:
    | "system"
    | "harness"
    | "user"
    | "thinking"
    | "assistant"
    | "tool_call"
    | "tool_result"
    | "summary"
    | "ephemeral";
  title: string;
  badge: string | null;
  tokens: number | null;
  rawChars: number;
  content: string;
  collapsedByDefault: boolean;
}

export interface TurnInspection extends TurnTiming {
  entryId: string;
  turnIndex: number;
  role: string;
  timestampMs: number;
  model: string | null;
  stopReason: string | null;
  costUsd: number;
  equivalentCost?: number | undefined;
  tokens: TurnTokens;
  sections: InspectorSection[];
}

export interface ContextBlockInspection {
  blockId: string;
  categoryKey: string;
  title: string;
  badge: string;
  tokens: number;
  rawChars: number;
  isHarness: boolean;
  isEphemeral: boolean;
  cacheStatus: CacheStatus;
  content: string;
  sourcePath: string | null;
}

export interface CodemodeInspection {
  callId: string;
  spanId: string | null;
  title: string;
  status: string;
  wallMs: number;
  totalWorkMs: number;
  peakConcurrency: number;
  scriptCode: string | null;
  span: CodemodeSpanSummary | null;
  argsText: string | null;
  resultPreview: string | null;
  error: string | null;
  modelUsageTokens: CodemodeModelUsageTokens | null;
  costUsd: number | null;
}

export interface AgentRequestView {
  requestId: string;
  provider: string | null;
  model: string | null;
  state: string;
  stopReason: string | null;
  ttftMs: number | null;
  responseMs: number | null;
  effTps: number | null;
  input: number | null;
  output: number | null;
  reasoning: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  costUsd: number | null;
  equivalentCost?: number;
}

export interface AgentInspection {
  node: AgentNode;
  requests: AgentRequestView[];
}
