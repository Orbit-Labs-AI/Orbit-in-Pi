import { isRecord } from "../kit/json.ts";
import { plainLine } from "../kit/text.ts";
import type { TaskRecord } from "../records/record.ts";
import { TASK_STATUSES, type TaskMeta, type TaskResult, type TaskStatus } from "../records/task.ts";

/** A task as tools, commands and the panel show it. Sessions keep it as the details of the tools' results. */
export interface TaskSummary {
  readonly taskId: string;
  readonly name: string;
  readonly command: string;
  readonly cwd: string;
  readonly status: TaskStatus;
  readonly createdAt: string;
  readonly startedAt?: string;
  readonly endedAt?: string;
  readonly durationMs: number;
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly ownerInstanceId: string;
  readonly piSessionId?: string;
  readonly socketName: string;
  readonly ownedByCurrentInstance: boolean;
  readonly sessionName: string;
  readonly logPath: string;
  readonly attachCommand?: string;
  readonly reason?: string;
}

/** A task in a saved transcript. Older ones say neither how it ended nor how long it took. */
export type TaskLine = Pick<TaskSummary, "taskId" | "name" | "status"> & {
  readonly exitCode?: unknown;
  readonly durationMs?: unknown;
};

export function isTaskLine(value: unknown): value is TaskLine {
  return (
    isRecord(value) &&
    typeof value.taskId === "string" &&
    typeof value.name === "string" &&
    TASK_STATUSES.some((status) => status === value.status)
  );
}

const timeBetween = (start: string, end: number): number => Math.max(0, end - Date.parse(start)) || 0;

interface Reading {
  readonly record: TaskRecord;
  readonly meta: TaskMeta;
  readonly result: TaskResult | undefined;
  readonly owned: boolean;
  readonly attachCommand: string;
}

export function summarize({ record, meta, result, owned, attachCommand }: Reading): TaskSummary {
  const { taskId, command, cwd, createdAt, startedAt, ownerInstanceId, piSessionId, socketName, sessionName } = meta;
  const start = result?.startedAt ?? startedAt ?? createdAt;
  return {
    taskId,
    // A default name is the start of the command, which can hold line breaks and control sequences.
    name: plainLine(meta.name).replace(/\s+/g, " ").trim(),
    command,
    cwd,
    status: result?.status ?? (owned ? meta.status : "unknown"),
    createdAt,
    durationMs: timeBetween(start, result ? Date.parse(result.endedAt) : Date.now()),
    exitCode: result?.exitCode ?? null,
    signal: result?.signal ?? null,
    ownerInstanceId,
    socketName,
    ownedByCurrentInstance: owned,
    sessionName,
    logPath: record.log,
    ...(startedAt ? { startedAt } : {}),
    ...(result ? { endedAt: result.endedAt } : {}),
    ...(piSessionId ? { piSessionId } : {}),
    ...(result?.reason ? { reason: result.reason } : {}),
    ...(owned && !result ? { attachCommand } : {}),
  };
}

export function outcome({ status, exitCode }: Pick<TaskSummary, "status" | "exitCode">): string {
  return typeof exitCode === "number" ? `${status}, exit ${exitCode}` : status;
}

/** How long it has run by now, also when the summary is older. */
export function elapsed({ endedAt, durationMs, startedAt, createdAt }: TaskSummary): number {
  return endedAt ? durationMs : timeBetween(startedAt ?? createdAt, Date.now());
}
