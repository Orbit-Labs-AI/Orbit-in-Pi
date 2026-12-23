import { Type } from "typebox";
import { plainLine } from "../kit/text.ts";
import type { LogChunk } from "../output/log.ts";
import { outcome, type TaskSummary } from "../tasks/summary.ts";
import type { WaitResult } from "../tasks/waits.ts";
import type { TaskTool } from "./tool.ts";
import { oneOf, taskValue, toTaskValue } from "./values.ts";
import { logView, taskListView, waitView } from "./views.ts";

type TaskList = { readonly tasks: readonly TaskSummary[] };

const statusParameters = Type.Object({ taskIds: Type.Optional(Type.Array(Type.String(), { maxItems: 50 })) });
const statusValue = Type.Object({ tasks: Type.Array(taskValue) });

export const statusTool: TaskTool<typeof statusParameters, typeof statusValue, TaskList> = {
  name: "task_status",
  label: "Task Status",
  description:
    "List task IDs, names, status and exit codes (plus duration in codemode). Defaults to the current branch.",
  promptSnippet: "Inspect one or more background tasks",
  executionMode: "parallel",
  annotations: { readOnlyHint: true },
  parameters: statusParameters,
  value: statusValue,
  run: async ({ args: { taskIds = [] }, tasks }) => ({
    tasks: taskIds.length ? await Promise.all(taskIds.map((taskId) => tasks.get(taskId))) : await tasks.list(),
  }),
  text: ({ tasks }) =>
    tasks.map((task) => `${task.taskId}: ${outcome(task)} (${task.name})`).join("\n") ||
    "No background tasks on the current session branch.",
  toValue: ({ tasks }) => ({ tasks: tasks.map(toTaskValue) }),
  title: ({ taskIds }, paint) =>
    `${paint.fg("toolTitle", paint.bold("task status"))} ${paint.fg("dim", plainLine(taskIds?.join(", ") || "current branch"))}`,
  view: taskListView,
};

const logParameters = Type.Object({
  taskId: Type.String(),
  source: Type.Optional(oneOf(["log", "screen"], { default: "log" })),
  offset: Type.Optional(
    Type.Integer({
      description: "Byte to start at; a negative one counts from the end: -4096 reads the last 4 KiB",
    }),
  ),
  limitBytes: Type.Optional(Type.Integer({ minimum: 4, maximum: 65_536 })),
  screenLines: Type.Optional(Type.Integer({ minimum: 1, maximum: 500 })),
  stripAnsi: Type.Optional(
    Type.Boolean({
      default: true,
      description: "Text as the terminal shows it: no control sequences, only the last state of a progress line",
    }),
  ),
});
const logValue = Type.Object({
  text: Type.String(),
  offset: Type.Integer(),
  nextOffset: Type.Integer({ description: "The offset of the next page" }),
  endOfLog: Type.Boolean({ description: "The page ends where the log ends now" }),
});

export const logsTool: TaskTool<typeof logParameters, typeof logValue, LogChunk> = {
  name: "task_logs",
  label: "Task Logs",
  description: "Read a bounded byte range from a task log or capture the current live terminal screen.",
  promptSnippet: "Read a bounded chunk of persisted output or the live terminal screen",
  executionMode: "parallel",
  annotations: { readOnlyHint: true },
  parameters: logParameters,
  value: logValue,
  run: ({ args: { taskId, source, offset, limitBytes, screenLines, stripAnsi }, tasks }) =>
    source === "screen"
      ? tasks.screen(taskId, { lines: screenLines, plain: stripAnsi })
      : tasks.logs(taskId, { offset, limit: limitBytes, plain: stripAnsi }),
  text: ({ text, source, offset, nextOffset, endOfLog }) =>
    source === "log" ? `${text}\n\n[offset ${offset} → ${nextOffset}; endOfLog=${endOfLog}]` : text,
  toValue: ({ text, offset, nextOffset, endOfLog }) => ({ text, offset, nextOffset, endOfLog }),
  title: ({ taskId, source = "log" }, paint) =>
    `${paint.fg("toolTitle", paint.bold("task logs"))} ${paint.fg("accent", plainLine(taskId))} ${paint.fg("dim", plainLine(source))}`,
  view: logView,
};

const waitParameters = Type.Object({
  taskIds: Type.Array(Type.String(), { minItems: 1, maxItems: 50 }),
  mode: Type.Optional(oneOf(["any", "all"], { default: "all" })),
  timeoutSeconds: Type.Optional(Type.Integer({ minimum: 1, maximum: 86_400 })),
});
const waitValue = Type.Object({
  completed: Type.Array(taskValue),
  pending: Type.Array(Type.String(), { description: "Ids of the tasks that still run" }),
  timedOut: Type.Boolean(),
});

export const waitTool: TaskTool<typeof waitParameters, typeof waitValue, WaitResult> = {
  name: "task_wait",
  label: "Wait for Tasks",
  description:
    "Wait for any or all selected tasks to finish. No timeout by default: a server can run forever. Check task_logs for readiness or pass timeoutSeconds.",
  promptSnippet: "Wait for task completion without repeated LLM polling",
  annotations: { readOnlyHint: true },
  parameters: waitParameters,
  value: waitValue,
  progress: ({ taskIds }) => ({ text: `Waiting for ${taskIds.length} task(s)…`, details: { waiting: taskIds } }),
  run: ({ args: { taskIds, ...options }, tasks, signal }) => tasks.wait(taskIds, { ...options, signal }),
  text({ completed, pending, timedOut }) {
    const lines = completed.map((task) => `${task.taskId}: ${outcome(task)}`);
    if (pending.length) lines.push(`Pending: ${pending.join(", ")}`);
    if (timedOut) lines.push("Wait timed out; pending tasks are still running.");
    return lines.join("\n") || "No task state changed.";
  },
  toValue: ({ completed, pending, timedOut }) => ({
    completed: completed.map(toTaskValue),
    pending: [...pending],
    timedOut,
  }),
  title: ({ taskIds, mode = "all" }, paint) =>
    `${paint.fg("toolTitle", paint.bold("task wait"))} ${paint.fg("muted", `${plainLine(mode)} · ${taskIds.length} task(s)`)}`,
  view: waitView,
};
