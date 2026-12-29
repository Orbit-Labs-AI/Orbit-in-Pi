import type { TurnTiming, TurnTokens } from "./snapshot.ts";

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
  content: string;
  sourcePath: string | null;
}

/** The texts of a script or of one of its calls; the snapshot has the rest. */
export interface CodemodeInspection {
  scriptCode: string | null;
  argsText: string | null;
  resultPreview: string | null;
  error: string | null;
}

export interface AgentRequestView {
  provider: string | null;
  model: string | null;
  state: string;
  stopReason: string | null;
  ttftMs: number | null;
  effTps: number | null;
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  costUsd: number | null;
  equivalentCost?: number;
}

export interface AgentInspection {
  requests: AgentRequestView[];
}
