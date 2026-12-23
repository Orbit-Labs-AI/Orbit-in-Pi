import { randomUUID } from "node:crypto";
import { join } from "node:path";

const TASK_ID = /^bg_[0-9a-f]{32}$/;
const INSTANCE_START = /^run_(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)(\d{3})_/;

export function storeFolder(project: string): string {
  return join(project, ".pi", "background-tasks");
}

export function newTaskId(): string {
  return `bg_${randomUUID().replaceAll("-", "")}`;
}

export function isTaskId(taskId: string): boolean {
  return TASK_ID.test(taskId);
}

/** `run_<time>_p<pid>_<suffix>`: when a Pi process started and which one it is, readable from the id alone. */
export function newInstanceId(): string {
  const time = new Date().toISOString().replaceAll(/[-:.Z]/g, "");
  return `run_${time}_p${process.pid}_${randomUUID().slice(0, 6)}`;
}

export function instanceStart(instanceId: string): number | undefined {
  const parts = INSTANCE_START.exec(instanceId)?.slice(1).map(Number);
  if (!parts) return undefined;
  const [year = 0, month = 1, day = 1, hours = 0, minutes = 0, seconds = 0, ms = 0] = parts;
  return Date.UTC(year, month - 1, day, hours, minutes, seconds, ms);
}

export function socketName(instanceId: string): string {
  return `pi-bg-${instanceId.replaceAll(/[^a-zA-Z0-9_-]/g, "-").slice(0, 56)}`;
}

export function sessionName(taskId: string): string {
  return `pi-${taskId}`;
}
