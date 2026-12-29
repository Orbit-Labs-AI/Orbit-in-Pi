import { isRecord } from "../kit/json.ts";
import { SCHEMA_VERSION } from "../protocol.mjs";

export const MAX_TIMEOUT_SECONDS = 604_800;

export const TASK_STATUSES = [
  "starting",
  "running",
  "completed",
  "failed",
  "cancelled",
  "timed_out",
  "interrupted",
  "unknown",
] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];
type EndStatus = Exclude<TaskStatus, "starting" | "running" | "unknown">;
const STOP_REASONS = ["cancelled", "timed_out", "quit"] as const;
export type StopReason = (typeof STOP_REASONS)[number];

export interface TaskMeta {
  readonly schemaVersion: number;
  readonly taskId: string;
  readonly ownerInstanceId: string;
  /** Where that Pi runs: its process id means nothing on another host, VM or container. */
  readonly ownerHost?: string;
  readonly piSessionId?: string;
  /** Read by releases before 0.1.11: without it they take a task for one of every branch. */
  readonly visibilityScope?: string;
  readonly sessionName: string;
  readonly socketName: string;
  readonly name: string;
  readonly command: string;
  readonly cwd: string;
  readonly shell: string;
  readonly runnerPid?: number;
  readonly sessionEnv?: Readonly<Record<string, string>>;
  readonly status: "starting" | "running";
  readonly createdAt: string;
  readonly startedAt?: string;
  readonly timeoutSeconds?: number;
  readonly notifyOnCompletion: boolean;
  readonly notifiedAt?: string;
}

export interface TaskResult {
  readonly schemaVersion: number;
  readonly taskId: string;
  readonly status: EndStatus;
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly startedAt?: string;
  readonly endedAt: string;
  readonly reason?: string;
}

export interface StopRequest {
  readonly reason: StopReason;
  readonly requestedAt: string;
}

export function isLive(status: TaskStatus): boolean {
  return status === "starting" || status === "running";
}

/** "unknown" is neither live nor ended: another Pi runs the task, and only that one can tell. */
export function hasEnded(status: TaskStatus): status is EndStatus {
  return !isLive(status) && status !== "unknown";
}

type Check = (value: unknown) => boolean;
type Checks<T> = { readonly [K in keyof T]-?: Check };

const text: Check = (value) => typeof value === "string";
const number: Check = Number.isSafeInteger;
const version: Check = (value) => value === SCHEMA_VERSION;
const flag: Check = (value) => typeof value === "boolean";
const orNull =
  (check: Check): Check =>
  (value) =>
    value === null || check(value);
const optional =
  (check: Check): Check =>
  (value) =>
    value === undefined || check(value);
const oneOf =
  <T>(values: readonly T[]): Check =>
  (value) =>
    values.some((known) => known === value);

/** Fields that another release added stay in the record. */
function shape<T>(checks: Checks<T>): (value: unknown) => value is T {
  const fields = Object.entries<Check>(checks);
  return (value): value is T => isRecord(value) && fields.every(([name, check]) => check(value[name]));
}

export const isTaskMeta = shape<TaskMeta>({
  schemaVersion: version,
  taskId: text,
  ownerInstanceId: text,
  ownerHost: optional(text),
  piSessionId: optional(text),
  visibilityScope: optional(text),
  sessionName: text,
  socketName: text,
  name: text,
  command: text,
  cwd: text,
  shell: text,
  runnerPid: optional(
    (value) => typeof value === "number" && Number.isSafeInteger(value) && value > 1 && value <= 0x7fff_ffff,
  ),
  sessionEnv: optional((value) => isRecord(value) && Object.values(value).every(text)),
  status: oneOf(TASK_STATUSES.filter(isLive)),
  createdAt: text,
  startedAt: optional(text),
  timeoutSeconds: optional(
    (value) => typeof value === "number" && number(value) && value > 0 && value <= MAX_TIMEOUT_SECONDS,
  ),
  notifyOnCompletion: flag,
  notifiedAt: optional(text),
});

export const isTaskResult = shape<TaskResult>({
  schemaVersion: version,
  taskId: text,
  status: oneOf(TASK_STATUSES.filter(hasEnded)),
  exitCode: orNull(number),
  signal: orNull(text),
  startedAt: optional(text),
  endedAt: text,
  reason: optional(text),
});

export const isStopRequest = shape<StopRequest>({ reason: oneOf(STOP_REASONS), requestedAt: text });
