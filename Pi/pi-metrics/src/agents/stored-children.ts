import { isRecord } from "../kit/json.ts";
import { AGENT_MODES } from "../kit/metrics/contract.ts";
import { isIdentifier, isSessionPath, isToolCallId } from "../kit/metrics/observation.ts";
import { holds, isString, matching, oneOf, orNull, type Check } from "../kit/shape.ts";
import { isCount, isMeasure } from "../numbers.ts";
import { emptyTotals } from "../usage/totals.ts";
import { childrenIn, exitCodeOf, isShellTask, type ToolChild } from "./tool-children.ts";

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

/** Before v3 the numbers of a subagent result were copied in case a session lost its details. */
export function legacyChildren(data: unknown, native: boolean): ToolChild[] {
  if (!isRecord(data) || data.version !== 1 || !Array.isArray(data.results)) return [];
  const { toolCallId, toolResultEntryId: entryId, mode } = data;
  if (
    !isToolCallId(toolCallId) ||
    !isIdentifier(entryId) ||
    (mode !== "single" && mode !== "parallel" && mode !== "chain")
  )
    return [];
  const results = data.results.flatMap((item) => {
    if (
      !isRecord(item) ||
      !isIdentifier(item.agent) ||
      !isCount(item.slot) ||
      !item.slot ||
      exitCodeOf(item.exitCode) === undefined
    )
      return [];
    const { agent, slot, model, exitCode, turns, input, output, cacheRead, cacheWrite, cost, costFromProvider } = item;
    return [
      {
        agent,
        slot,
        model,
        exitCode,
        status: exitCode === null ? "interrupted" : undefined,
        usage: {
          turns,
          input,
          output,
          cacheRead,
          cacheWrite,
          cost: { total: cost, totalFromProvider: costFromProvider },
        },
      },
    ];
  });
  return childrenIn({ results }, { toolCallId, toolName: "subagent", entryId, native, status: "complete" });
}
