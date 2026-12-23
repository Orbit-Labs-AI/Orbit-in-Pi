import { isRecord } from "../kit/json.ts";
import { formatDuration, plainLine, plainText } from "../kit/text.ts";
import { isTaskLine, type TaskSummary } from "../tasks/summary.ts";
import { badge, type Paint } from "../transcript/look.ts";

export interface View {
  /** Undefined for details this release does not know: a session can hold those of any other. */
  draw(details: unknown, paint: Paint, expanded: boolean): string | undefined;
  waiting?(paint: Paint): string;
}

type Draw<D> = (details: D, paint: Paint, expanded: boolean) => string;

function view<D>(read: (details: unknown) => D | undefined, draw: Draw<D>): View {
  return {
    draw(details, paint, expanded) {
      const known = read(details);
      return known === undefined ? undefined : draw(known, paint, expanded);
    },
  };
}

const COLLAPSED_TASKS = 5;
const COLLAPSED_LINES = 4;

type DrawTask = Pick<TaskSummary, "taskId" | "name" | "status" | "cwd" | "durationMs" | "logPath" | "exitCode">;
const isTask = (value: unknown): value is DrawTask =>
  isRecord(value) &&
  typeof value.cwd === "string" &&
  typeof value.logPath === "string" &&
  Number.isFinite(value.durationMs) &&
  (value.exitCode === null || Number.isSafeInteger(value.exitCode)) &&
  isTaskLine(value);

export const taskView = view(
  (details) => (isTask(details) ? details : undefined),
  (task, paint, expanded) => {
    const head = `${badge(paint, task.status)} ${paint.fg("accent", plainLine(task.taskId))} ${paint.fg("muted", plainLine(task.name))}`;
    if (!expanded) return head;
    const facts = [
      `cwd: ${plainLine(task.cwd)}`,
      `runtime: ${formatDuration(task.durationMs)}`,
      ...(task.exitCode === null ? [] : [`exit: ${task.exitCode}`]),
      `log: ${plainLine(task.logPath)}`,
    ];
    return [head, ...facts.map((fact) => paint.fg("dim", fact))].join("\n");
  },
);

export const taskListView = view(
  (details) => (isRecord(details) && Array.isArray(details.tasks) ? details.tasks.filter(isTaskLine) : undefined),
  (tasks, paint, expanded) => {
    const shown = expanded ? tasks : tasks.slice(0, COLLAPSED_TASKS);
    const lines = shown.map(
      ({ status, taskId, name }) => `${status.padEnd(11)} ${plainLine(taskId)}  ${plainLine(name)}`,
    );
    return paint.fg("muted", lines.join("\n") || "No tasks");
  },
);

export const logView = view(
  (details) => (isRecord(details) && typeof details.text === "string" ? { ...details, text: details.text } : undefined),
  ({ text, nextOffset, endOfLog }: { text: string; nextOffset?: unknown; endOfLog?: unknown }, paint, expanded) => {
    // The model may ask for raw output, which must not reach the terminal as it is.
    const shown = plainText(expanded ? text : text.split("\n").slice(-COLLAPSED_LINES).join("\n"));
    const position = `next offset ${Number(nextOffset) || 0}${endOfLog === true ? " · end" : ""}`;
    return `${paint.fg("dim", shown || "No output")}\n${paint.fg("muted", position)}`;
  },
);

export const waitView: View = {
  ...view(
    (details) =>
      isRecord(details) && Array.isArray(details.completed) && Array.isArray(details.pending)
        ? { completed: details.completed.length, pending: details.pending.length, timedOut: details.timedOut === true }
        : undefined,
    ({ completed, pending, timedOut }, paint) => {
      const label = timedOut ? paint.fg("error", "wait timed out") : paint.fg("success", "wait complete");
      return `${label} ${paint.fg("dim", `· ${completed} complete · ${pending} pending`)}`;
    },
  ),
  waiting: (paint) => paint.fg("accent", "● waiting…"),
};
