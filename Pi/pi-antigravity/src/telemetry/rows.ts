import { blob, decode } from "./protobuf.ts";
import type { SqliteRow } from "./sqlite.ts";
import type { AgyInputs, ChildConversation } from "./types.ts";

/** AGY's numbers for the kinds of a step. */
export const STEP = { userInput: 14, answer: 15, compaction: 23, toolCall: 132 } as const;

const DONE = 3;
const FAILED = 4;
/** The states after which AGY does not change a step any more. */
const FINISHED: readonly unknown[] = [DONE, FAILED, 5, 6, 7, 12];

export function isRequest({ step_type }: SqliteRow): boolean {
  return step_type === STEP.answer || step_type === STEP.compaction;
}

export function isFinished({ status }: SqliteRow): boolean {
  return FINISHED.includes(status);
}

/** An older step that still counts as running was left by a killed agy; waiting for it would hold back all later ones. */
export function lastAnsweredPrompt(rows: readonly SqliteRow[]): number {
  const isLast = (type: number) => (row: SqliteRow) => row.step_type === type && isFinished(row);
  const answer = rows.findLastIndex(isLast(STEP.answer));
  const prompt = rows.slice(0, Math.max(0, answer)).findLast(isLast(STEP.userInput));
  return typeof prompt?.idx === "number" ? prompt.idx : -1;
}

/** A prompt is stored when it arrives; a long tool result arrives in the error field, so a failed call counts too. */
export function inputOf({ step_type, status }: SqliteRow): keyof AgyInputs | undefined {
  if (step_type === STEP.userInput) return status === DONE ? "prompts" : undefined;
  return step_type === STEP.toolCall && (status === DONE || status === FAILED) ? "toolResults" : undefined;
}

/** The conversations a finished tool step started, which only the text of its result names. */
export function childConversationsOf(row: SqliteRow): ChildConversation[] {
  const [metadata, payload] = [blob(row.metadata), blob(row.payload)];
  if (row.step_type !== STEP.toolCall || !metadata || !payload) return [];
  const tool = decode(metadata).message(4).text(2);
  if (tool !== "invoke_subagent" && tool !== "run_workflow") return [];
  const args = decode(payload).message(140).messages(1);
  const role = args
    .filter((pair) => pair.text(1) === "Role")
    .map((pair) => pair.text(2).trim())
    .find(Boolean);
  const named = payload.toString("latin1").matchAll(/"conversationId":\s*"([0-9A-Za-z._:-]{1,128})"/g);
  const ids = new Set([...named].flatMap(([, id]) => id ?? []));
  return [...ids].map((conversationId) => ({ conversationId, tool, ...(role ? { role } : {}) }));
}
