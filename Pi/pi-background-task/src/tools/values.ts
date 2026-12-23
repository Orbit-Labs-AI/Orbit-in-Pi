import { Type, type Static } from "typebox";
import { TASK_STATUSES } from "../records/task.ts";
import type { TaskSummary } from "../tasks/summary.ts";

/** `{ type: "string", enum }`: providers such as Google reject the anyOf of a union of constants. */
export function oneOf<const T extends string>(values: readonly T[], options: { default?: T } = {}) {
  return Type.Unsafe<T>({ type: "string", enum: [...values], ...options });
}

export const taskValue = Type.Object({
  taskId: Type.String(),
  name: Type.String(),
  status: oneOf(TASK_STATUSES),
  exitCode: Type.Union([Type.Integer(), Type.Null()], { description: "null while it runs or when a signal ended it" }),
  durationMs: Type.Number(),
});

export function toTaskValue({ taskId, name, status, exitCode, durationMs }: TaskSummary): Static<typeof taskValue> {
  return { taskId, name, status, exitCode, durationMs };
}
