import { existsSync } from "node:fs";
import { lstat, mkdir, rm, rmdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { orUndefined } from "../async.ts";
import { foldersIn, hasCode } from "./files.ts";
import { assertSafeProject, closeToOthers } from "./guard.ts";
import { isTaskId, storeFolder } from "./names.ts";
import { TaskRecord } from "./record.ts";
import type { TaskMeta } from "./task.ts";

const isFolder = async (path: string): Promise<boolean> => Boolean((await orUndefined(lstat(path)))?.isDirectory());

/** The task records of a project: `.pi/background-tasks/instances/<Pi process>/<task>/`. */
export class TaskStore {
  readonly folder: string;
  readonly #instanceId: string;
  /** Other processes' records are read only in a trusted project: a repository can ship any. */
  readonly #readsOthers: boolean;
  /** One object for each task of this process, so that the changes to its record wait for each other. */
  readonly #own = new Map<string, TaskRecord>();

  constructor(project: string, instanceId: string, { trusted = true }: { trusted?: boolean } = {}) {
    this.folder = storeFolder(project);
    this.#instanceId = instanceId;
    this.#readsOthers = trusted;
  }

  get #instances(): string {
    return join(this.folder, "instances");
  }

  /** Only the first task creates a store: a folder that Pi merely opens gets no .pi/ to commit. */
  async open(): Promise<void> {
    if (existsSync(this.#instances)) await this.#secure();
  }

  async create(meta: TaskMeta): Promise<TaskRecord> {
    const record = this.own(meta.taskId);
    await this.#secure();
    await mkdir(dirname(record.folder), { recursive: true, mode: 0o700 });
    await closeToOthers(dirname(record.folder));
    record.create(meta);
    return record;
  }

  own(taskId: string): TaskRecord {
    const record = this.#own.get(taskId) ?? new TaskRecord(join(this.#instances, this.#instanceId), taskId);
    this.#own.set(taskId, record);
    return record;
  }

  async find(taskId: string): Promise<TaskRecord | undefined> {
    if (!isTaskId(taskId)) throw new Error(`Invalid taskId: ${taskId}`);
    const own = this.own(taskId);
    if (own.exists && (await isFolder(dirname(own.folder))) && (await isFolder(own.folder))) return own;
    if (!this.#readsOthers) return undefined;
    for (const instanceId of await this.instances()) {
      if (instanceId === this.#instanceId) continue;
      const record = this.#record(instanceId, taskId);
      if (record.exists && (await isFolder(record.folder))) return record;
    }
    return undefined;
  }

  async instances(): Promise<string[]> {
    return this.#readsOthers ? foldersIn(this.#instances) : [this.#instanceId];
  }

  async records(instanceId = this.#instanceId): Promise<TaskRecord[]> {
    const folder = join(this.#instances, instanceId);
    if (!(await isFolder(folder))) return [];
    const taskIds = await foldersIn(folder);
    return taskIds.filter(isTaskId).map((taskId) => this.#record(instanceId, taskId));
  }

  async allRecords(): Promise<TaskRecord[]> {
    return (await Promise.all((await this.instances()).map((instanceId) => this.records(instanceId)))).flat();
  }

  async remove(record: TaskRecord): Promise<void> {
    await rm(record.folder, { recursive: true, force: true });
    if (record.instanceId === this.#instanceId) this.#own.delete(record.taskId);
    await rmdir(dirname(record.folder)).catch((error: unknown) => {
      if (!hasCode(error, "ENOENT", "ENOTEMPTY")) throw error;
    });
  }

  async removeInstance(instanceId: string, records: readonly TaskRecord[]): Promise<void> {
    if (instanceId === this.#instanceId || !(await isFolder(join(this.#instances, instanceId)))) return;
    // Never recursively erase an instance: it may also contain notes or a newer task.
    for (const record of records) if (record.instanceId === instanceId) await this.remove(record);
  }

  #record(instanceId: string, taskId: string): TaskRecord {
    return instanceId === this.#instanceId
      ? this.own(taskId)
      : new TaskRecord(join(this.#instances, instanceId), taskId);
  }

  /** Every folder is checked before anything is created in it: mkdir and the .gitignore would follow a linked one. */
  async #secure(): Promise<void> {
    await assertSafeProject(dirname(this.folder));
    for (const folder of [this.folder, this.#instances]) {
      await mkdir(folder, { recursive: true, mode: 0o700 });
      await closeToOthers(folder);
    }
    // Stores of earlier releases have none, and a git add -A would commit commands and their output.
    await orUndefined(writeFile(join(this.folder, ".gitignore"), "*\n", { mode: 0o600, flag: "wx" }));
  }
}
