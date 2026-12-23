import { AGENT_MODES, isIdentifier, isSessionPath, isToolCallId } from "../contract/observation.ts";
import { holds, isString, matching, oneOf, orNull, type Check } from "../contract/shape.ts";
import { isRecord } from "../kit/json.ts";
import { isCount, isMeasure } from "../numbers.ts";
import { emptyTotals, promptTokens, type Totals } from "../usage/totals.ts";
import { costOf, exitCodeOf, isShellTask, modelRef, type ToolChild } from "./tool-children.ts";

const PLAIN = /^[^\x00-\x1f\x7f-\x9f]*$/;
const plain = matching(PLAIN);
const plainOrNull = orNull(matching(PLAIN, 256));

const CHILD: Readonly<Partial<Record<keyof ToolChild, Check>>> = {
  key: isString,
  mode: oneOf(AGENT_MODES),
  status: oneOf(["running", "complete", "interrupted", "error"]),
  slot: isCount,
  turns: isCount,
  label: plain,
  agentId: plain,
  parentAgentId: plainOrNull,
  provider: plainOrNull,
  model: plainOrNull,
  sessionId: plainOrNull,
  sessionFile: orNull(isSessionPath),
  tokens: (value) => isRecord(value) && Object.keys(emptyTotals()).every((key) => isMeasure(value[key])),
  exitCode: (value) => exitCodeOf(value) !== undefined,
};

/**
 * What the session keeps of the agents a codemode script started: the results of the tools it calls are in no other
 * entry.
 */
export interface StoredChildren {
  readonly version: 1;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly children: readonly ToolChild[];
}

export function readChildren(data: unknown): StoredChildren | undefined {
  if (!isRecord(data) || data.version !== 1 || !Array.isArray(data.children)) return undefined;
  const { toolCallId, toolName } = data;
  if (!isToolCallId(toolCallId) || typeof toolName !== "string") return undefined;
  const children = data.children.flatMap((raw) => {
    if (!isRecord(raw) || !holds(raw, CHILD) || !String(raw.key).startsWith(`${toolCallId}\0`)) return [];
    // SAFETY: CHILD checked every field but the three set here.
    const child = raw as unknown as ToolChild;
    // Up to 0.0.24 every shell task a script listed was stored as an agent.
    if (isShellTask(child.mode, child.tokens, child.sessionFile)) return [];
    const durationMs = isMeasure(child.durationMs) ? child.durationMs : null;
    const key = `${toolCallId}\0${child.slot}\0${child.agentId}`;
    const nativeIncluded = child.nativeIncluded === true;
    return [{ ...child, key, toolCallId, toolName, toolResultEntryId: null, durationMs, nativeIncluded }];
  });
  return children.length ? { version: 1, toolCallId, toolName, children } : undefined;
}

interface DelegatedUsage {
  slot: number;
  agent: string;
  model: string | null;
  exitCode: number | null;
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  cost: number | null;
  costFromProvider?: boolean;
  turns: number | null;
}

/** The numbers of a result of the `subagent` tool, kept in case its details are pruned. */
export interface Delegation {
  version: 1;
  toolResultEntryId: string;
  toolCallId: string;
  mode: "single" | "parallel" | "chain";
  results: DelegatedUsage[];
}

const count = (value: unknown): number | null => (isCount(value) ? value : null);

function delegatedUsage(raw: unknown, slot: unknown, usage: unknown): DelegatedUsage[] {
  if (!isRecord(raw) || !isRecord(usage) || !isIdentifier(raw.agent) || !isCount(slot) || !slot) return [];
  const exitCode = exitCodeOf(raw.exitCode);
  if (exitCode === undefined) return [];
  const { cost } = usage;
  const priced = usage.costFromProvider === true || (isRecord(cost) && cost.totalFromProvider === true);
  return [
    {
      slot,
      agent: raw.agent,
      model: isIdentifier(raw.model) ? raw.model : null,
      exitCode,
      input: count(usage.input),
      output: count(usage.output),
      cacheRead: count(usage.cacheRead),
      cacheWrite: count(usage.cacheWrite),
      cost: costOf(cost),
      ...(priced ? { costFromProvider: true } : {}),
      turns: count(usage.turns),
    },
  ];
}

function delegation(
  mode: unknown,
  toolCallId: unknown,
  toolResultEntryId: unknown,
  results: DelegatedUsage[],
): Delegation | undefined {
  if (mode !== "single" && mode !== "parallel" && mode !== "chain") return undefined;
  if (!isToolCallId(toolCallId) || !isIdentifier(toolResultEntryId) || !results.length) return undefined;
  return { version: 1, toolResultEntryId, toolCallId, mode, results };
}

export function delegationOf(details: unknown, toolCallId: string, toolResultEntryId: string): Delegation | undefined {
  if (!isRecord(details) || !Array.isArray(details.results)) return undefined;
  const results = details.results.flatMap((raw, index) =>
    delegatedUsage(raw, index + 1, isRecord(raw) ? raw.usage : undefined),
  );
  return delegation(details.mode, toolCallId, toolResultEntryId, results);
}

/** The same numbers read back; they lie flat in the stored results. */
export function readDelegation(data: unknown): Delegation | undefined {
  if (!isRecord(data) || data.version !== 1 || !Array.isArray(data.results)) return undefined;
  const results = data.results.flatMap((raw) => delegatedUsage(raw, isRecord(raw) ? raw.slot : undefined, raw));
  return delegation(data.mode, data.toolCallId, data.toolResultEntryId, results);
}

/** The agents of a delegation, as they would be read from the details that are gone. */
export function delegatedChildren(
  { toolCallId, toolResultEntryId, results }: Delegation,
  nativeIncluded: boolean,
): ToolChild[] {
  return results.map((result) => {
    const { slot, agent, model, exitCode, turns, cost, costFromProvider } = result;
    const prompt = {
      input: result.input ?? 0,
      cacheRead: result.cacheRead ?? 0,
      cacheWrite: result.cacheWrite ?? 0,
    };
    const output = result.output ?? 0;
    const tokens: Totals = {
      ...emptyTotals(),
      ...prompt,
      output,
      totalTokens: promptTokens(prompt) + output,
      cost: cost ?? 0,
    };
    return {
      key: `${toolCallId}\0${slot}\0${agent}`,
      mode: "subagent",
      toolName: "subagent",
      toolCallId,
      toolResultEntryId,
      slot,
      agentId: agent,
      label: agent,
      parentAgentId: null,
      ...modelRef(undefined, model),
      status: exitCode === null ? "interrupted" : exitCode === 0 ? "complete" : "error",
      exitCode,
      turns: turns ?? 0,
      durationMs: null,
      tokens,
      ...(costFromProvider ? { costFromProvider } : {}),
      nativeIncluded,
      sessionId: null,
      sessionFile: null,
    };
  });
}
