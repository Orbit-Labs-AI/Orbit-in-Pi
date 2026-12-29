import type { AgentMode } from "../kit/metrics/contract.ts";
import type { BillingKind } from "../usage/billing.ts";
import type { CacheMiss, CacheStatus } from "../usage/cache-health.ts";
import type { CostSource } from "../usage/cost.ts";
import type { Totals } from "../usage/totals.ts";

/** What the dashboard shows. A Rex pane gets it through a socket, so it holds nothing but JSON. */
export interface DashboardSnapshot {
  version: number;
  /** The lengths of the lists, of which the snapshot holds the latest part. */
  listTotals: ListTotals;
  session: DashboardSessionMeta;
  model: DashboardModelParams;
  telemetry: DashboardTelemetry;
  agents: DashboardAgents;
  context: DashboardContext;
  contents: ContextContents;
  turns: TurnSummary[];
  trajectory: { points: TrajectoryPoint[]; events: TrajectoryEvent[] };
  codemode: DashboardCodemode;
}

export type Appearance = "dark" | "light";

export interface DashboardSessionMeta {
  sessionName: string | null;
  cwd: string;
  gitBranch: string | null;
  status: "idle" | "working" | "error";
  /** What Pi's theme is made for. */
  appearance: Appearance;
  recordingError: boolean;
}

export interface DashboardModelRates {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWrite1h: number | null;
  imageOutput: number | null;
  activeTierAbove: number | null;
}

/** The model in use; null where the model or Pi does not say. */
export interface DashboardModelParams {
  provider: string | null;
  id: string | null;
  responseModel: string | null;
  /** The level the user asked for, and the one the provider was sent. */
  thinkingLevel: string | null;
  providerThinkingLevel: string | null;
  contextWindow: number | null;
  maxTokens: number | null;
  reserveTokens: number | null;
  billing: BillingKind;
  costSource: CostSource;
  rates: DashboardModelRates | null;
  promptCache: { shortTtlMs: number | null; longTtlMs: number | null } | null;
  inputModalities: string[] | null;
  inputLimits: {
    maxRequestBytes: number | null;
    imagesPerMessage: number | null;
    imagesPerRequest: number | null;
  } | null;
  settings: {
    codemodeMode: string | null;
    cacheWarming: string | null;
    autoCompaction: boolean | null;
  };
}

export interface ModelBreakdownRow {
  provider: string;
  model: string;
  requests: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  costUsd: number;
  equivalentCost?: number;
}

/** What moves while a request runs. */
export interface LiveFigures {
  waitingMs: number | null;
  activeTtftMs: number | null;
  liveObsTps: number | null;
  effTps: number | null;
}

export interface DashboardLatency extends LiveFigures {
  latestTtftMs: number | null;
  meanTtftMs: number | null;
  p50TtftMs: number | null;
  p95TtftMs: number | null;
  minTtftMs: number | null;
  maxTtftMs: number | null;
  cachedAvgTtftMs: number | null;
  uncachedAvgTtftMs: number | null;
  /** The last rate that was certain, for as long as that of the running activity is not. */
  retainedEffTps: number | null;
  /** Milliseconds for each output token, over the requests EFF TPS covers. */
  tpotMs: number | null;
  coveredRequests: number;
  totalRequests: number;
  wallSplit: { ttftMs: number; streamMs: number; compactionMs: number; toolMs: number };
}

export interface DashboardCacheHealth {
  latestHitPct: number | null;
  cumulativeHitPct: number | null;
  prefixHitPct: number | null;
  savingsUsd: number;
  withoutCacheUsd: number;
  wasteTokens: number;
  wasteUsd: number;
  misses: Record<CacheMiss, number>;
  hitSteps: number;
  eligibleSteps: number;
}

export interface DashboardTelemetry {
  /** Usage of agents that Pi's own totals may already hold. */
  unresolvedOverlap: boolean;
  nativeTotals: Totals;
  unattributedChildTotals: Totals;
  grandTotals: Totals;
  latency: DashboardLatency;
  cacheHealth: DashboardCacheHealth;
  perModel: ModelBreakdownRow[];
  httpErrors: { status: number; count: number }[];
}

export interface ModeSummaryRow {
  unresolvedOverlap?: boolean;
  mode: AgentMode;
  label: string;
  agents: number;
  active: number;
  failed: number;
  turns: number;
  costUsd: number;
  equivalentCost?: number;
  nativeIncluded: boolean;
}

export type AgentStatus = "running" | "complete" | "interrupted" | "error";

export interface AgentNode {
  unresolvedOverlap?: boolean;
  agentKey: string;
  parentAgentKey: string | null;
  mode: AgentMode;
  source: string;
  agentId: string;
  label: string;
  status: AgentStatus;
  provider: string | null;
  model: string | null;
  turns: number;
  requests: number;
  ttftMs: number | null;
  effTps: number | null;
  tokens: Totals;
  cacheHitPct: number | null;
  costUsd: number;
  exitCode: number | null;
  nativeIncluded: boolean;
  toolCallId: string | null;
  childSessionId: string | null;
}

export interface DashboardAgents {
  unresolvedOverlap: boolean;
  totalAgents: number;
  activeAgents: number;
  rejectedEvents: number;
  byMode: ModeSummaryRow[];
  nodes: AgentNode[];
}

/** What the context consists of, in the order it is counted. Colors and filters of the dashboard follow the keys. */
export const CATEGORIES = {
  system_prompt: "System Prompt",
  rules_context: "Rules & Project Context",
  skills: "Skills",
  tool_defs: "Tool & Codemode Definitions",
  harness_injected: "Harness-Injected Context",
  user_messages: "User Messages",
  assistant_text: "Assistant Text",
  assistant_thinking: "Thinking / Reasoning",
  tool_calls_results: "Tool Calls & Results",
  summaries: "Compaction & Branch Summaries",
} as const;

export type CategoryKey = keyof typeof CATEGORIES;
export const CATEGORY_KEYS = Object.keys(CATEGORIES) as readonly CategoryKey[];

export interface ContextCategoryItem {
  blockId: string;
  name: string;
  badge: string;
  rawChars: number;
  isHarness: boolean;
  isEphemeral: boolean;
  /** The request before this one had it too, so that it can come from the cache. */
  isShared: boolean;
}

export interface ContextCategoryRow {
  key: string;
  label: string;
  rawChars: number;
  /** How many of its texts the request before this one had. */
  shared: number;
  items: ContextCategoryItem[];
}

/** What the model could get but has not. */
export interface ContextDeferredRow {
  key: string;
  label: string;
  rawChars: number;
  items: { name: string; badge: string; rawChars: number }[];
}

/** How full the context is: a few numbers, which change with every message and while a reply streams. */
export interface DashboardContext {
  usedTokens: number | null;
  contextWindow: number | null;
  remainingTokens: number | null;
  toCompactionTokens: number | null;
  percent: number | null;
  /** No reply has counted it yet, so that Pi estimates it by the length of the texts. */
  isEstimated: boolean;
  cacheBoundaryTokens: number | null;
}

/** What it consists of, by the length of each text. Only a request, a compaction or an edit changes that. */
export interface ContextContents {
  categories: ContextCategoryRow[];
  deferred: ContextDeferredRow[];
}

export interface TurnTokens {
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface TurnTiming {
  ttftMs: number | null;
  streamMs: number | null;
  effTps: number | null;
}

export interface TurnSummary extends TurnTiming {
  turnIndex: number;
  entryId: string;
  role: string;
  customType: string | null;
  isHarnessInjected: boolean;
  isEphemeral: boolean;
  harnessInjectionCount: number;
  timestampMs: number;
  provider: string | null;
  model: string | null;
  stopReason: string | null;
  tokens: TurnTokens;
  costUsd: number;
  equivalentCost?: number | undefined;
  cacheStatus: CacheStatus;
  toolCount: number;
  preview: string;
}

/** A turn is timed after it, and its point of the trajectory, were sent. */
export interface TimingCorrection extends TurnTiming {
  entryId: string;
  turnIndex: number;
  stepIndex: number;
}

export interface TrajectoryPoint extends TurnTiming {
  stepIndex: number;
  entryId: string;
  timestampMs: number;
  cacheRead: number;
  freshInput: number;
  cacheWrite: number;
  output: number;
  reasoning: number;
  costUsd: number;
  equivalentCost?: number | undefined;
  cacheStatus: CacheStatus;
  model: string | null;
  stopReason: string | null;
}

export type TrajectoryEventKind =
  | "compaction"
  | "retry_http"
  | "model_switch"
  | "cache_eviction"
  | "cache_miss"
  | "abort"
  | "error"
  | "branch_switch";

export interface TrajectoryEvent {
  id: string;
  timestampMs: number;
  stepIndex: number | null;
  kind: TrajectoryEventKind;
  label: string;
  detail: string;
}

export interface CodemodeSpanSummary {
  spanId: string;
  kind: "tool" | "modelCall";
  name: string;
  model: string | null;
  startOffsetMs: number | null;
  endOffsetMs: number | null;
  durationMs: number;
  status: "running" | "ok" | "error" | "cancelled";
  costUsd: number | null;
  tokens: number | null;
  error: string | null;
}

export interface CodemodeModelUsageTokens {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
}

export interface CodemodeExecutionSummary {
  callId: string;
  startedAtMs: number;
  wallMs: number;
  totalWorkMs: number;
  peakConcurrency: number;
  status: "running" | "ok" | "error";
  toolCount: number;
  modelCallCount: number;
  costUsd: number | null;
  modelUsageTokens: CodemodeModelUsageTokens | null;
  inclusiveUsageTokens?: CodemodeModelUsageTokens | null;
  spans: CodemodeSpanSummary[];
}

export interface DashboardCodemode {
  /** The index of `executions[0]` among all runs of the branch. */
  firstRun: number;
  activeCount: number;
  liveToolConcurrency: number;
  liveModelCallConcurrency: number;
  peakConcurrency: number;
  totalExecutions: number;
  totalModelCallCostUsd: number;
  executions: CodemodeExecutionSummary[];
}

/** What each list of a dashboard holds. It has the latest part of them and asks for older pages. */
export interface ListItems {
  turns: TurnSummary;
  points: TrajectoryPoint;
  events: TrajectoryEvent;
  codemode: CodemodeExecutionSummary;
}

export type PagedList = keyof ListItems;
export type ListTotals = Record<PagedList, number>;

/** Items of one list from the index `start`; `total` is the length of the whole list. */
export type DashboardPage = {
  [L in PagedList]: { list: L; start: number; total: number; items: ListItems[L][] };
}[PagedList];

export const PAGE_LIMIT = 1000;
export const DASHBOARD_WINDOW = 1000;
export const CODEMODE_HISTORY = 64;

export function windowed<T>(list: readonly T[]): T[] {
  return list.slice(-DASHBOARD_WINDOW);
}
