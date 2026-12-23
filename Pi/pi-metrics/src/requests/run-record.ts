import type { DeltaKind } from "./request-meter.ts";

export interface ToolTiming {
  requestId: string | null;
  toolCallId: string;
  toolName: string;
  parentToolCallId?: string;
  startOffsetMs: number | null;
  endOffsetMs: number | null;
  durationMs: number;
  finished: boolean;
  isError: boolean | null;
}

/** One activity as the session keeps it: from agent_start to agent_settled, with its retries and continuations. */
export interface RunRecord {
  schemaVersion: 2;
  runId: string;
  state: "running" | "settled" | "interrupted";
  timingBasis: "agent_start" | "unavailable";
  startedAt: string | null;
  endedAt: string | null;
  elapsedMs: number | null;
  ttftMs: number | null;
  firstTextMs: number | null;
  firstThinkingMs: number | null;
  firstToolCallMs: number | null;
  firstDeltaKind: DeltaKind | null;
  loops: number;
  /** The ids and tools are listed once the activity ended, not copied into every record on the way. */
  listsComplete: boolean;
  requestCount: number;
  toolCount: number;
  requestIds: string[];
  messageEntryIds: string[];
  completedRequests: number;
  pendingRequests: number;
  eligibleRequests: number;
  reportedOutputTokens: number;
  knownReasoningTokens: number;
  positiveReasoningBreakdowns: number;
  reasoningUnknownOrZeroRequests: number;
  measuredRequestMs: number;
  coveredRequestMs: number;
  /** Absent in records from before rates were taken from the stream alone. */
  coveredStreamMs?: number;
  coveredOutputTokens: number;
  effectiveTps: number | null;
  throughputBasis: string;
  toolWallMs: number;
  tools: ToolTiming[];
  aborted: boolean;
  recordingComplete: boolean;
}
