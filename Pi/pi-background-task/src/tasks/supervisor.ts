import { watch, type FSWatcher } from "node:fs";
import { orUndefined } from "../async.ts";
import { FILES } from "../protocol.mjs";
import type { Inspection } from "../terminal/terminal.ts";
import type { RunningTask } from "./running.ts";

interface Following {
  readonly expiresAt?: number | undefined;
  /** Writes its record again. */
  restore(): Promise<unknown>;
}

interface Followed {
  readonly task: RunningTask;
  readonly restore: Following["restore"];
  files?: FSWatcher | undefined;
  timeout?: NodeJS.Timeout;
}

interface SupervisorOptions {
  readonly everyMs: number;
  expired(taskId: string): Promise<unknown>;
  ended(task: RunningTask): Promise<unknown>;
  lost(taskId: string): void;
  /** Its runner is not there: records the end when its terminal is gone too. */
  examine(task: RunningTask, inspection: Inspection): Promise<unknown>;
}

/** Follows the tasks this process runs until they end. It looks at them once a second while there are any. */
export class Supervisor {
  readonly #options: SupervisorOptions;
  readonly #followed = new Map<string, Followed>();
  #timer: NodeJS.Timeout | undefined;
  #checking = false;
  #disposed = false;

  constructor(options: SupervisorOptions) {
    this.#options = options;
  }

  get active(): boolean {
    return this.#timer !== undefined;
  }

  get taskIds(): string[] {
    return [...this.#followed.keys()];
  }

  get(taskId: string): RunningTask | undefined {
    return this.#followed.get(taskId)?.task;
  }

  add(task: RunningTask, { expiresAt, restore }: Following): void {
    // Its start can outlast the session it was made in.
    if (this.#disposed) return;
    const { taskId } = task.record;
    const followed: Followed = { task, restore };
    this.#followed.set(taskId, followed);
    if (expiresAt !== undefined) {
      const expire = (): void => void orUndefined(this.#options.expired(taskId));
      followed.timeout = setTimeout(expire, Math.max(0, expiresAt - Date.now())).unref();
    }
    this.#watch(followed);
    this.#timer ??= setInterval(() => void orUndefined(this.check()), this.#options.everyMs).unref();
  }

  release(taskId: string): boolean {
    const followed = this.#followed.get(taskId);
    if (!followed) return false;
    this.#followed.delete(taskId);
    followed.files?.close();
    clearTimeout(followed.timeout);
    if (!this.#followed.size) {
      clearInterval(this.#timer);
      this.#timer = undefined;
    }
    return true;
  }

  dispose(): void {
    this.#disposed = true;
    for (const taskId of this.taskIds) this.release(taskId);
  }

  /** Finds the ends no file event told: a missed one, and a runner that was killed. */
  async check(): Promise<void> {
    if (this.#checking) return;
    this.#checking = true;
    try {
      const inspection: Inspection = new Map();
      for (const taskId of this.taskIds) await this.#checkTask(taskId, inspection);
    } finally {
      this.#checking = false;
    }
  }

  async #checkTask(taskId: string, inspection: Inspection): Promise<void> {
    const followed = this.#followed.get(taskId);
    if (!followed) return;
    const { task } = followed;
    if (!task.record.ended) {
      this.#watch(followed);
      // A `git clean -fdx` takes the records of running commands along, and nobody could read or stop those any more.
      if (task.runnerSeen && !task.record.exists) await orUndefined(followed.restore());
      if (task.runnerSeen) return;
      await orUndefined(this.#options.examine(task, inspection));
    }
    if (task.record.ended) await this.#end(task);
    else if (!task.record.exists && this.release(taskId)) this.#options.lost(taskId);
  }

  async #end(task: RunningTask): Promise<void> {
    try {
      await this.#options.ended(task);
    } catch {
      // Trying again every second would hold up the tasks after it.
      if (this.release(task.record.taskId)) this.#options.lost(task.record.taskId);
    }
  }

  #watch(followed: Followed): void {
    if (followed.files) return;
    try {
      const files = watch(followed.task.record.folder, (_event, name) => {
        if (name === FILES.result) void this.#end(followed.task);
      });
      files.on("error", () => {
        files.close();
        followed.files = undefined;
      });
      followed.files = files;
    } catch {}
  }
}
