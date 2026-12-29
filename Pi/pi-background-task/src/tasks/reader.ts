import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { endMark, stoppedStatus } from "../protocol.mjs";
import type { TaskRecord } from "../records/record.ts";
import type { TaskMeta, TaskResult } from "../records/task.ts";
import type { Inspection } from "../terminal/terminal.ts";
import { ownerIsGone } from "./owner.ts";
import type { RunningTask } from "./running.ts";
import { summarize, type TaskSummary } from "./summary.ts";

interface ReaderOptions {
  readonly instanceId: string;
  readonly startingGraceMs: number;
  running(record: TaskRecord, meta: TaskMeta): RunningTask;
}

export class TaskReader {
  readonly #options: ReaderOptions;
  /** Summaries of ended tasks by folder: they no longer change, and a project keeps two weeks of them. */
  readonly #ended = new Map<string, TaskSummary>();

  constructor(options: ReaderOptions) {
    this.#options = options;
  }

  async read(record: TaskRecord, inspection?: Inspection): Promise<TaskSummary> {
    const known = this.#ended.get(record.folder);
    if (known) return known;
    const meta = await metaOf(record);
    const owned = record.instanceId === this.#options.instanceId;
    const task = this.#options.running(record, meta);
    let result = await record.result();
    if (!result && (owned || ownerIsGone(meta)) && (await this.#isGone(task, meta, inspection))) {
      await task.endRest();
      await this.#recordDisappearance(record, meta);
      result = await record.result();
    }
    if (owned && result?.startedAt) await finishLog(record.log, result);
    const { attachCommand } = task.terminal;
    const summary = summarize({ record, meta, result, owned, attachCommand });
    if (result) this.#ended.set(record.folder, summary);
    return summary;
  }

  forget(record: TaskRecord): void {
    this.#ended.delete(record.folder);
  }

  /** The record is written before the terminal opens, so a task that still starts is not gone without one. */
  async #isGone(task: RunningTask, { status, createdAt }: TaskMeta, inspection?: Inspection): Promise<boolean> {
    if (status === "starting" && Date.now() - Date.parse(createdAt) < this.#options.startingGraceMs) return false;
    return !(await task.isRunning(inspection));
  }

  async #recordDisappearance(record: TaskRecord, { startedAt }: TaskMeta): Promise<void> {
    const stop = await record.stopRequest();
    const status = stop ? stoppedStatus(stop.reason) : "interrupted";
    const reason = stop?.reason ?? "tmux session disappeared without a result";
    record.finish({ status, exitCode: null, signal: null, startedAt, reason });
  }
}

/** The runner writes its result before tmux closes the output pipe. Never block on a dead logger or an old release. */
async function finishLog(path: string, result: TaskResult): Promise<void> {
  const remaining = Math.min(500, Date.parse(result.endedAt) + 500 - Date.now());
  const until = performance.now() + remaining;
  for (let ms = 2; performance.now() < until && !existsSync(endMark(path)); ms = Math.min(50, ms * 2)) await delay(ms);
}

export async function metaOf(record: TaskRecord): Promise<TaskMeta> {
  const meta = await record.meta();
  if (!meta) throw new Error(`Task metadata is missing: ${record.taskId}`);
  return meta;
}
