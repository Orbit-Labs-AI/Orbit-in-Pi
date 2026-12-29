import { MODE_LABELS, modeOf, namedMode } from "../contract/observation.ts";
import { isRecord, type JsonRecord } from "../kit/json.ts";
import type { AgentMode } from "../kit/metrics/contract.ts";
import { isIdentifier, isSessionPath, isToolCallId } from "../kit/metrics/observation.ts";
import { isCount, isMeasure } from "../numbers.ts";
import type { AgentStatus } from "../protocol/snapshot.ts";
import { emptyTotals, hasUsage, promptTokens, type Totals } from "../usage/totals.ts";

const CONTROLS = /[\x00-\x1f\x7f-\x9f]/g;
const MAX_LABEL = 128;

/** A name another program chose, short enough for a table and on one line; undefined when nothing is left of it. */
export function label(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = value.replace(CONTROLS, " ").replace(/\s+/g, " ").trim();
  return cleaned.slice(0, MAX_LABEL) || undefined;
}

/** A model as programs write it: with its provider beside it, or before it as in `google/gemini`. */
function modelRef(rawProvider: unknown, rawModel: unknown): { provider: string | null; model: string | null } {
  const provider = label(rawProvider) ?? null;
  const model = label(rawModel) ?? null;
  const [, named, rest] = (provider === null && /^([^/]+)\/(.+)$/.exec(model ?? "")) || [];
  return named && rest ? { provider: named, model: rest } : { provider, model };
}

const STATUS_WORDS: Readonly<Record<AgentStatus, readonly string[]>> = {
  running: ["running", "in_progress", "working", "pending", "queued"],
  interrupted: ["aborted", "interrupted", "cancelled", "canceled", "killed"],
  error: ["failed", "error"],
  complete: ["completed", "complete", "ok", "done", "succeeded", "success"],
};
const STATUS_OF = new Map(
  Object.entries(STATUS_WORDS).flatMap(([status, words]) => words.map((word) => [word, status as AgentStatus])),
);

interface Outcome {
  readonly status: unknown;
  readonly stopReason: unknown;
  readonly exitCode: number | null;
}

/** What the program says itself, else what its stop reason or exit code means. */
function statusOf({ status, stopReason, exitCode }: Outcome, otherwise: AgentStatus): AgentStatus {
  const named = typeof status === "string" ? STATUS_OF.get(status.trim().toLowerCase()) : undefined;
  if (named) return named;
  if (stopReason === "aborted") return "interrupted";
  return stopReason === "error" || exitCode ? "error" : otherwise;
}

/** An agent a tool reports in the details of its result: numbers, names and paths, never a task or what was said. */
export interface ToolChild {
  key: string;
  /** The reply that called the tool; providers use a call id again for a later reply. */
  assistantId?: string;
  mode: AgentMode;
  toolName: string;
  toolCallId: string;
  toolResultEntryId: string | null;
  slot: number;
  /** Original position in results when a tool supplies its own slot or step. */
  resultSlot?: number;
  agentId: string;
  label: string;
  parentAgentId: string | null;
  provider: string | null;
  model: string | null;
  status: AgentStatus;
  exitCode: number | null;
  turns: number;
  durationMs: number | null;
  tokens: Totals;
  costFromProvider?: boolean;
  /** Pi's own totals already hold its usage. */
  nativeIncluded: boolean;
  sessionId: string | null;
  sessionFile: string | null;
}

interface ToolCallOf {
  readonly toolName: string;
  readonly toolCallId: string;
  readonly entryId: string | null;
  readonly native: boolean;
  /** What an agent without a status of its own is taken for. */
  readonly status: AgentStatus;
}

/** The names programs use for each count, the preferred one first. */
const COUNTS = {
  input: ["input", "inputTokens", "input_tokens"],
  output: ["output", "outputTokens", "output_tokens"],
  reasoning: ["reasoning", "reasoningTokens", "thinking_tokens"],
  imageOutput: ["imageOutput", "imageOutputTokens"],
  cacheRead: ["cacheRead", "cacheReadTokens", "cache_read_tokens"],
  cacheWrite: ["cacheWrite", "cacheWriteTokens", "cache_write_tokens"],
  cacheWrite1h: ["cacheWrite1h", "cacheWrite1hTokens"],
  totalTokens: ["totalTokens", "total_tokens"],
} as const;
const { input, output, cacheRead, cacheWrite } = COUNTS;
const USAGE_KEYS = [...input, ...output, ...cacheRead, ...cacheWrite, "cost", "costUsd", "totalTokens"];
const LISTS = ["results", "steps", "workers", "agents", "tasks", "members", "nodes", "branches", "children"];
const NAMES = ["agent", "worker", "member", "name", "role", "id", "stepName"];
/** Shapes of a delegation, which name no way of working together. */
const DELEGATIONS: ReadonlySet<unknown> = new Set(["single", "parallel", "chain"]);

export function mayHoldAgents(details: JsonRecord): boolean {
  return [...LISTS, "agent", "usage"].some((key) => key in details);
}

/** Null when a signal or an error ended the process; undefined for anything that is no exit code. */
export function exitCodeOf(value: unknown): number | null | undefined {
  return value === null || Number.isSafeInteger(value) ? (value as number | null) : undefined;
}

function costOf(value: unknown): number | null {
  const cost = isRecord(value) ? value.total : value;
  return isMeasure(cost) ? cost : null;
}

function reportedUsage(raw: JsonRecord | undefined): Totals | undefined {
  if (!raw || !USAGE_KEYS.some((key) => Object.hasOwn(raw, key))) return undefined;
  const reported = (names: readonly string[]): number | undefined => names.map((name) => raw[name]).find(isCount);
  const count = (key: keyof typeof COUNTS): number => reported(COUNTS[key]) ?? 0;
  const prompt = { input: count("input"), cacheRead: count("cacheRead"), cacheWrite: count("cacheWrite") };
  const decoded = count("output");
  return {
    ...prompt,
    output: decoded,
    reasoning: Math.min(decoded, count("reasoning")),
    imageOutput: Math.min(decoded, count("imageOutput")),
    cacheWrite1h: Math.min(prompt.cacheWrite, count("cacheWrite1h")),
    totalTokens: reported(COUNTS.totalTokens) ?? promptTokens(prompt) + decoded,
    cost: costOf(raw.cost) ?? costOf(raw.costUsd) ?? 0,
  };
}

function modeHint({ orchestrationMode, mode, kind }: JsonRecord): string | undefined {
  if (typeof orchestrationMode === "string") return orchestrationMode;
  if (typeof mode === "string" && !DELEGATIONS.has(mode)) return mode;
  return typeof kind === "string" ? kind : undefined;
}

/** The first list that holds anything, or the details themselves when they describe one agent. */
function itemsIn(details: JsonRecord): unknown[] {
  const list = LISTS.map((key) => details[key]).find((value) => Array.isArray(value) && value.length > 0);
  if (Array.isArray(list)) return list;
  const named = [details.agent, details.worker, details.name].some((name) => typeof name === "string");
  const priced = isRecord(details.usage) || isMeasure(details.cost) || isMeasure(details.costUsd);
  return named && priced ? [details] : [];
}

/**
 * A background tool lists shell tasks, which are no agents unless they report usage or a session: every task_status
 * call once added running agents that never were.
 */
export function isShellTask(mode: AgentMode, usage: Totals | undefined, sessionFile: string | null): boolean {
  return mode === "background" && !sessionFile && !(usage && hasUsage(usage));
}

class ToolDetails {
  readonly #details: JsonRecord;
  readonly #call: ToolCallOf;
  readonly #mode: AgentMode | undefined;

  constructor(details: JsonRecord, call: ToolCallOf) {
    this.#details = details;
    this.#call = call;
    this.#mode = namedMode(modeHint(details)) ?? namedMode(call.toolName);
  }

  get children(): ToolChild[] {
    return itemsIn(this.#details).flatMap((item, index) => (isRecord(item) ? (this.#child(item, index) ?? []) : []));
  }

  #child(item: JsonRecord, index: number): ToolChild | undefined {
    const { toolName, toolCallId, entryId, native, status } = this.#call;
    const hint = modeHint(item);
    // The items of a tool that names no way of working, such as a list of files or products, are agents only when they
    // carry a usage object or a session: names, prices and token fields prove nothing.
    const known = this.#mode !== undefined || namedMode(hint) !== undefined;
    const rawUsage = isRecord(item.usage) ? item.usage : known ? item : undefined;
    const usage = reportedUsage(rawUsage);
    const sessionFile = [item.sessionFile, item.sessionPath].find(isSessionPath) ?? null;
    const name = NAMES.map((key) => item[key]).find((value) => value !== undefined && value !== null);
    const named = known && typeof name === "string" && name.trim() !== "";
    const mode = modeOf(hint, this.#mode ?? "subagent");
    if ((!named && !usage && !sessionFile) || isShellTask(mode, usage, sessionFile)) return undefined;
    const slot = [item.slot, item.step].find(isCount) ?? index + 1;
    const agentId = label(item.agentId ?? item.id ?? name) ?? `${toolName}-${slot}`;
    const exitCode = exitCodeOf(item.exitCode) ?? null;
    const priced = isRecord(rawUsage?.cost) && rawUsage.cost.totalFromProvider === true;
    return {
      key: `${toolCallId}\0${slot}\0${agentId}`,
      mode,
      toolName,
      toolCallId,
      toolResultEntryId: entryId,
      slot,
      ...(entryId && slot !== index + 1 ? { resultSlot: index + 1 } : {}),
      agentId,
      label: label(name) ?? `${MODE_LABELS[this.#mode ?? "subagent"]}-${slot}`,
      parentAgentId: label(item.parentAgentId) ?? null,
      ...modelRef(item.provider, item.responseModel ?? item.model),
      status: statusOf({ status: item.status ?? item.state, stopReason: item.stopReason, exitCode }, status),
      exitCode,
      turns: turnsOf(item, usage),
      durationMs: isMeasure(item.durationMs) ? item.durationMs : null,
      tokens: usage ?? emptyTotals(),
      ...(priced ? { costFromProvider: true } : {}),
      nativeIncluded: native,
      sessionId: isIdentifier(item.sessionId) ? item.sessionId : null,
      sessionFile,
    };
  }
}

function turnsOf({ usage: raw, turns }: JsonRecord, usage: Totals | undefined): number {
  const reported = [isRecord(raw) ? raw.turns : undefined, turns].find(isCount);
  return reported ?? Number(usage !== undefined && usage.input + usage.output > 0);
}

export function childrenIn(details: unknown, call: ToolCallOf): ToolChild[] {
  return isRecord(details) && isToolCallId(call.toolCallId) ? new ToolDetails(details, call).children : [];
}
