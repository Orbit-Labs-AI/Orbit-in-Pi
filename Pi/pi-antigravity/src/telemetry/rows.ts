import { AGENT_TOOLS } from "../acp/tool-calls.ts";
import { firstLine } from "../text/lines.ts";
import { field } from "../values.ts";
import { blob, decode, type ProtoMessage } from "./protobuf.ts";
import type { SqliteRow } from "./sqlite.ts";
import type { AgyInputs, ChildConversation } from "./types.ts";

/** AGY's numbers for the kinds of a step; a `mail` comes from another agent or from AGY itself. */
export const STEP = { userInput: 14, answer: 15, modelError: 17, compaction: 23, mail: 101, toolCall: 132 } as const;

const DONE = 3;
const FAILED = 4;
/** The states after which AGY does not change a step any more, and what each says of it. */
const FINISHED: Readonly<Record<number, "done" | "failed" | "cancelled">> = {
  [DONE]: "done",
  [FAILED]: "failed",
  5: "cancelled",
  6: "cancelled",
  7: "failed",
  12: "cancelled",
};
const ASKING = 9;

export function isRequest({ step_type }: SqliteRow): boolean {
  return step_type === STEP.answer || step_type === STEP.compaction;
}

export type StepState = "running" | "asking" | "done" | "failed" | "cancelled";

export function stateOf({ status }: SqliteRow): StepState {
  return FINISHED[Number(status)] ?? (status === ASKING ? "asking" : "running");
}

export function isFinished({ status }: SqliteRow): boolean {
  return FINISHED[Number(status)] !== undefined;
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

export const toolResultOf = (call: ProtoMessage): string => call.message(2).text(1);

/** A prompt may quote other conversations; only the result names those this call started. */
export function childConversationsOf(row: SqliteRow): ChildConversation[] {
  const [metadata, payload] = [blob(row.metadata), blob(row.payload)];
  if (row.step_type !== STEP.toolCall || !metadata || !payload) return [];
  const tool = decode(metadata).message(4).text(2);
  if (!AGENT_TOOLS.has(tool)) return [];
  const call = decode(payload).message(140);
  const args = call.messages(1);
  const argument = (name: string): string | undefined =>
    args.map((pair) => (pair.text(1) === name ? pair.text(2).trim() : "")).find(Boolean);
  const [role, task] = [argument("Role"), firstLine(argument("Prompt"))];
  const named = toolResultOf(call).matchAll(/"conversationId":\s*"([0-9A-Za-z._:-]{1,128})"/g);
  const ids = new Set([...named].flatMap(([, id]) => id ?? []));
  const started = { tool, stepIdx: Number(row.idx), ...field("role", role), ...field("task", task) };
  return [...ids].map((conversationId) => ({ conversationId, ...started }));
}
