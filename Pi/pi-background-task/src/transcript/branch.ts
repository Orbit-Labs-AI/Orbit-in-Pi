import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isRecord } from "../kit/json.ts";
import { COMPLETION_MESSAGE, STARTED_ENTRY } from "./entries.ts";

type Entry = ReturnType<ExtensionContext["sessionManager"]["getBranch"]>[number];
type BranchSource = Pick<ExtensionContext["sessionManager"], "getBranch">;

const taskIn = (value: unknown): string[] =>
  isRecord(value) && typeof value.taskId === "string" ? [value.taskId] : [];

/** A direct task_start leaves its result; of one that codemode called only the entry it appends is on the branch. */
function startedBy(entry: Entry): string[] {
  if (entry.type === "custom") return entry.customType === STARTED_ENTRY ? taskIn(entry.data) : [];
  if (entry.type !== "message" || entry.message.role !== "toolResult") return [];
  return entry.message.toolName === "task_start" ? taskIn(entry.message.details) : [];
}

function announcedBy(entry: Entry): string[] {
  if (entry.type !== "custom_message" || entry.customType !== COMPLETION_MESSAGE) return [];
  const tasks = isRecord(entry.details) ? entry.details.tasks : undefined;
  return Array.isArray(tasks) ? tasks.flatMap(taskIn) : [];
}

export function startedTasks(session: BranchSource): ReadonlySet<string> {
  return new Set(session.getBranch().flatMap(startedBy));
}

export function announcedTasks(session: BranchSource): ReadonlySet<string> {
  return new Set(session.getBranch().flatMap(announcedBy));
}
