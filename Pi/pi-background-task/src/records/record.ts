import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { writeJsonAtomic } from "../kit/json.ts";
import { JobQueue } from "../kit/process-state.ts";
import { FILES, SCHEMA_VERSION, writeOnce } from "../protocol.mjs";
import { readRecord } from "./files.ts";
import { isTaskId, sessionName, socketName } from "./names.ts";
import {
  isStopRequest,
  isTaskMeta,
  isTaskResult,
  type StopReason,
  type StopRequest,
  type TaskMeta,
  type TaskResult,
} from "./task.ts";

export interface StartSignal {
  readonly args: readonly string[];
  readonly prefix: string | undefined;
}

type TaskEnd = Omit<TaskResult, "schemaVersion" | "taskId" | "endedAt">;

/** The folder of one task: what it runs, what it printed and how it ended. */
export class TaskRecord {
  readonly instanceId: string;
  readonly taskId: string;
  readonly folder: string;
  readonly #updates = new JobQueue();

  constructor(instanceFolder: string, taskId: string) {
    this.instanceId = basename(instanceFolder);
    this.taskId = taskId;
    this.folder = join(instanceFolder, taskId);
  }

  get log(): string {
    return this.#path("log");
  }

  get exists(): boolean {
    return existsSync(this.#path("meta"));
  }

  get ended(): boolean {
    return existsSync(this.#path("result"));
  }

  create(meta: TaskMeta): void {
    mkdirSync(this.folder, { mode: 0o700 });
    writeJsonAtomic(this.#path("meta"), meta);
    writeFileSync(this.log, "", { mode: 0o600, flag: "wx" });
  }

  /**
   * Undefined also when the names in it are not those its folder stands for: a record planted in a repository could
   * otherwise name the user's own tmux server and have its sessions read or ended.
   */
  async meta(): Promise<TaskMeta | undefined> {
    const meta = await readRecord(this.#path("meta"), isTaskMeta);
    return meta && this.#describes(meta) ? meta : undefined;
  }

  /** Changes run one after another, each on the record as it is then. */
  update(change: (meta: TaskMeta) => TaskMeta): Promise<void> {
    return this.#updates.run(async () => {
      const meta = await this.meta();
      if (!meta) throw new Error(`Task metadata is missing: ${this.taskId}`);
      const next = change(meta);
      if (next !== meta) writeJsonAtomic(this.#path("meta"), next);
    });
  }

  result(): Promise<TaskResult | undefined> {
    return readRecord(
      this.#path("result"),
      (value): value is TaskResult => isTaskResult(value) && value.taskId === this.taskId,
    );
  }

  finish({ status, exitCode, signal, startedAt, reason }: TaskEnd): void {
    if (this.ended) return;
    const endedAt = new Date().toISOString();
    const { taskId } = this;
    const result = { schemaVersion: SCHEMA_VERSION, taskId, status, exitCode, signal, startedAt, endedAt, reason };
    writeOnce(this.#path("result"), result);
  }

  stopRequest(): Promise<StopRequest | undefined> {
    return readRecord(this.#path("stop"), isStopRequest);
  }

  requestStop(reason: StopReason): void {
    if (!existsSync(this.#path("stop")))
      writeOnce(this.#path("stop"), { reason, requestedAt: new Date().toISOString() });
  }

  openGate(signal: StartSignal): void {
    writeOnce(this.#path("gate"), signal);
  }

  #path(name: keyof typeof FILES): string {
    return join(this.folder, FILES[name]);
  }

  #describes(meta: TaskMeta): boolean {
    return (
      isTaskId(this.taskId) &&
      meta.taskId === this.taskId &&
      meta.ownerInstanceId === this.instanceId &&
      meta.socketName === socketName(this.instanceId) &&
      meta.sessionName === sessionName(this.taskId)
    );
  }
}
