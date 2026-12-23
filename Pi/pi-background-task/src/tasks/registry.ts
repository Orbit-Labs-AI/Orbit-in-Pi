import { EventEmitter } from "node:events";
import { hostname } from "node:os";
import { fileURLToPath } from "node:url";
import { orUndefined } from "../async.ts";
import { errorMessage } from "../kit/text.ts";
import { readLogChunk, type LogChunk, type PageOptions } from "../output/log.ts";
import { plainOutput } from "../output/plain.ts";
import { RUNNER_LIMITS, SCHEMA_VERSION } from "../protocol.mjs";
import { newTaskId, sessionName, socketName } from "../records/names.ts";
import type { TaskRecord } from "../records/record.ts";
import { TaskStore } from "../records/store.ts";
import { hasEnded, isLive, type StopReason, type TaskMeta } from "../records/task.ts";
import { KEYS, type Key } from "../terminal/keys.ts";
import { nodeProgram } from "../terminal/programs.ts";
import type { TerminalServer } from "../terminal/terminal.ts";
import { isAbsent, TmuxServer } from "../terminal/tmux.ts";
import { pruneHistory } from "./history.ts";
import { CompletionLedger } from "./ledger.ts";
import { ownerIsGone } from "./owner.ts";
import { metaOf, TaskReader } from "./reader.ts";
import { RunningTask } from "./running.ts";
import { BranchScope } from "./scope.ts";
import type { TaskSummary } from "./summary.ts";
import { Supervisor } from "./supervisor.ts";
import { waitForTasks, type WaitOptions, type WaitResult } from "./waits.ts";

/** A Pi of an earlier release that still runs starts new tasks with this file of the updated package: it stays here. */
const RUNNER = fileURLToPath(new URL("../runner.mjs", import.meta.url));

interface StartInput {
  readonly command: string;
  readonly name?: string | undefined;
  readonly cwd: string;
  readonly timeoutSeconds?: number | undefined;
  readonly notifyOnCompletion?: boolean | undefined;
  readonly sessionEnv?: Readonly<Record<string, string>> | undefined;
}

interface SendInput {
  readonly text?: string | undefined;
  readonly enter?: boolean | undefined;
  readonly key?: Key | undefined;
}

interface TaskEvents {
  starting: [];
  started: [TaskSummary];
  ended: [TaskSummary];
  changed: [];
}

interface RegistryOptions {
  readonly project: string;
  readonly instanceId: string;
  readonly sessionId?: string;
  readonly branch?: () => ReadonlySet<string>;
  readonly trusted?: boolean;
  readonly server?: (name: string) => TerminalServer;
  readonly everyMs?: number;
  readonly limits?: Partial<typeof RUNNER_LIMITS>;
}

/** The background tasks of a project, as one Pi session starts, reads, waits for and stops them. */
export class TaskRegistry extends EventEmitter<TaskEvents> {
  readonly ledger: CompletionLedger;
  readonly #options: RegistryOptions;
  readonly #store: TaskStore;
  readonly #scope: BranchScope;
  readonly #reader: TaskReader;
  readonly #supervisor: Supervisor;
  #disposed = false;
  readonly #starts = new Set<Promise<TaskSummary>>();
  #stopping: Promise<void> | undefined;

  constructor(options: RegistryOptions) {
    super();
    this.setMaxListeners(0);
    const { project, instanceId, trusted = true, branch = () => new Set<string>(), limits, everyMs = 1_000 } = options;
    this.#options = options;
    this.#store = new TaskStore(project, instanceId, { trusted });
    this.#scope = new BranchScope(branch);
    this.ledger = new CompletionLedger(this.#store, this.#scope);
    this.#reader = new TaskReader({
      instanceId,
      // Longer than the runner waits at its gate, so that a start that died with Pi still gets an end.
      startingGraceMs: (limits?.gate ?? RUNNER_LIMITS.gate) + 5_000,
      running: (record, meta) => this.#running(record, meta),
    });
    this.#supervisor = new Supervisor({
      everyMs,
      expired: (taskId) => this.stop(taskId, { reason: "timed_out" }),
      ended: (task) => this.#announceEnd(task),
      lost: () => void this.emit("changed"),
      examine: ({ record }) => this.#reader.read(record),
    });
  }

  get active(): boolean {
    return this.#supervisor.active;
  }

  async open(): Promise<void> {
    await this.#store.open();
    await orUndefined(pruneHistory(this.#store));
    for (const record of await this.#store.records()) {
      if (record.ended) continue;
      // Without a readable record (a crash, a full disk) nothing can ever end it.
      const meta = await orUndefined(record.meta());
      if (meta) this.#follow(record, meta);
    }
    await this.#supervisor.check();
  }

  async start(input: StartInput): Promise<TaskSummary> {
    if (this.#stopping) throw new Error("Background tasks are stopping");
    const pending = this.#start(input);
    this.#starts.add(pending);
    try {
      return await pending;
    } finally {
      this.#starts.delete(pending);
    }
  }

  async #start(input: StartInput): Promise<TaskSummary> {
    if (this.#disposed) throw new Error("The session these tasks belong to has ended");
    if (!input.command.trim()) throw new Error("command must not be empty");
    this.#server(socketName(this.#options.instanceId)).assertAvailable();
    const meta = this.#describe(input);
    this.emit("starting");
    const record = await this.#store.create(meta);
    try {
      await this.#launch(record, meta);
    } catch (error) {
      await orUndefined(this.#recordFailedStart(record, meta, errorMessage(error)));
      throw error;
    }
    const summary = await this.get(meta.taskId);
    this.emit("started", summary);
    this.emit("changed");
    // A command can end before its folder is watched.
    if (record.ended) void orUndefined(this.#announceEnd(this.#running(record, meta)));
    return summary;
  }

  async get(taskId: string): Promise<TaskSummary> {
    return this.#reader.read(await this.#find(taskId));
  }

  async list(scope: "session" | "all" = "session"): Promise<TaskSummary[]> {
    const shown = scope === "all" ? () => true : this.#scope.filter();
    return this.#read((await this.#store.allRecords()).filter(({ taskId }) => shown(taskId)));
  }

  /** Ends the agent has not heard of, such as those from before a /reload. */
  async unannounced(): Promise<TaskSummary[]> {
    const ended = (await this.#read(await this.#store.records())).filter(({ status }) => hasEnded(status));
    const due = await Promise.all(ended.map(({ taskId }) => orUndefined(this.ledger.isDue(taskId))));
    return ended.filter((_task, index) => due[index]);
  }

  /** The branch's running tasks of this process, counted without reading a file. */
  liveCount(): number {
    const { taskIds } = this.#supervisor;
    return taskIds.length && taskIds.filter(this.#scope.filter()).length;
  }

  async logs(taskId: string, page: PageOptions = {}): Promise<LogChunk> {
    const record = await this.#find(taskId);
    await metaOf(record);
    return readLogChunk(taskId, record.log, page);
  }

  async screen(taskId: string, { lines = 200, plain = true } = {}): Promise<LogChunk> {
    const { terminal } = await this.#controlled(taskId, "read the screen of");
    const raw = await this.#whileRunning(taskId, terminal.screen(lines));
    const text = plain ? plainOutput(raw) : raw;
    const nextOffset = Buffer.byteLength(raw);
    return { taskId, source: "screen", text, offset: 0, nextOffset, endOfLog: true, truncated: false };
  }

  async send(taskId: string, { text, enter, key }: SendInput): Promise<TaskSummary> {
    const { terminal } = await this.#controlled(taskId, "send input to");
    if (text === undefined && !enter && !key) throw new Error("Provide text, enter, or key");
    if (!isLive((await this.get(taskId)).status)) throw new Error(`Task is not running: ${taskId}`);
    const keys = [...(key ? [KEYS[key]] : []), ...(enter ? ["Enter"] : [])];
    await this.#whileRunning(taskId, terminal.send(text, keys));
    return this.get(taskId);
  }

  async stop(
    taskId: string,
    { reason = "cancelled", force = false }: { reason?: StopReason; force?: boolean } = {},
  ): Promise<TaskSummary> {
    const task = await this.#controlled(taskId, "stop");
    const current = await this.get(taskId);
    if (hasEnded(current.status)) return current;
    await task.stop(reason, force);
    await this.#announceEnd(task);
    if (reason === "cancelled") await this.ledger.settle([taskId]);
    return this.get(taskId);
  }

  stopAll(): Promise<void> {
    return (this.#stopping ??= this.#stopAll().finally(() => {
      this.#stopping = undefined;
    }));
  }

  async #stopAll(): Promise<void> {
    await Promise.allSettled(this.#starts);
    const records = (await this.#store.records()).filter((record) => !record.ended);
    const stops = await Promise.allSettled(records.map(({ taskId }) => this.stop(taskId, { reason: "quit" })));
    const failures = stops.flatMap((stop, index) =>
      stop.status === "rejected" ? [`${records[index]?.taskId}: ${errorMessage(stop.reason)}`] : [],
    );
    if (failures.length) throw new Error(failures.join("; "));
  }

  wait(taskIds: readonly string[], options?: WaitOptions): Promise<WaitResult> {
    return waitForTasks(
      {
        ledger: this.ledger,
        get: (taskId) => this.get(taskId),
        follows: (taskId) => this.#supervisor.get(taskId) !== undefined,
        onChange: (listener) => {
          this.once("changed", listener);
          return () => this.off("changed", listener);
        },
        announce: (task) => this.emit("ended", task),
      },
      taskIds,
      options,
    );
  }

  async clear(taskIds: ReadonlySet<string>): Promise<number> {
    const finished = (await this.list()).filter((task) => hasEnded(task.status) && taskIds.has(task.taskId));
    for (const { taskId } of finished) {
      this.#supervisor.release(taskId);
      // Another Pi in the project can have removed it by now.
      const record = await this.#store.find(taskId);
      if (!record) continue;
      await this.#store.remove(record);
      this.#reader.forget(record);
    }
    if (finished.length) this.emit("changed");
    return finished.length;
  }

  refreshBranch(): void {
    this.#scope.reset();
    this.emit("changed");
  }

  dispose(): void {
    this.#disposed = true;
    this.#supervisor.dispose();
    this.removeAllListeners();
  }

  #describe({ command, name, cwd, timeoutSeconds, notifyOnCompletion = true, sessionEnv }: StartInput): TaskMeta {
    const { instanceId, sessionId } = this.#options;
    const taskId = newTaskId();
    return {
      schemaVersion: SCHEMA_VERSION,
      taskId,
      ownerInstanceId: instanceId,
      ownerHost: hostname(),
      visibilityScope: "session-tree",
      sessionName: sessionName(taskId),
      socketName: socketName(instanceId),
      name: name?.trim() || command.trim().slice(0, 80),
      command,
      cwd,
      shell: process.env.SHELL || "/bin/sh",
      status: "starting",
      createdAt: new Date().toISOString(),
      notifyOnCompletion,
      ...(timeoutSeconds === undefined ? {} : { timeoutSeconds }),
      ...(sessionEnv ? { sessionEnv } : {}),
      ...(sessionId ? { piSessionId: sessionId } : {}),
    };
  }

  /** The runner waits at its gate until the terminal saves the output, so that not even the first bytes are lost. */
  async #launch(record: TaskRecord, meta: TaskMeta): Promise<void> {
    const { limits } = this.#options;
    const runner = await this.#server(meta.socketName).start({
      session: meta.sessionName,
      cwd: meta.cwd,
      command: [nodeProgram(), RUNNER, record.folder, ...(limits ? [JSON.stringify(limits)] : [])],
      log: record.log,
    });
    record.openGate();
    const startedAt = new Date().toISOString();
    await record.update((current) => ({ ...current, status: "running", startedAt }));
    this.#scope.add(meta.taskId);
    this.#follow(record, { ...meta, startedAt }, runner);
  }

  async #recordFailedStart(record: TaskRecord, meta: TaskMeta, reason: string): Promise<void> {
    await orUndefined(this.#running(record, meta).terminal.close());
    record.finish({ status: "failed", exitCode: null, signal: null, reason });
  }

  #follow(record: TaskRecord, meta: TaskMeta, runner?: number): void {
    const { startedAt, timeoutSeconds } = meta;
    const expires = startedAt && timeoutSeconds ? Date.parse(startedAt) + timeoutSeconds * 1_000 : undefined;
    const terminal = this.#server(meta.socketName).terminal(meta.sessionName);
    this.#supervisor.add(new RunningTask(record, terminal, runner), expires);
  }

  #server(name: string): TerminalServer {
    return this.#options.server?.(name) ?? new TmuxServer(name);
  }

  #running(record: TaskRecord, { socketName: server, sessionName: session }: TaskMeta): RunningTask {
    return this.#supervisor.get(record.taskId) ?? new RunningTask(record, this.#server(server).terminal(session));
  }

  async #find(taskId: string): Promise<TaskRecord> {
    const record = await this.#store.find(taskId);
    if (!record) throw new Error(`Task not found: ${taskId}`);
    return record;
  }

  /** The task, if this process may act on it. One whose Pi is gone belongs to no one: any Pi may stop it. */
  async #controlled(taskId: string, act: string): Promise<RunningTask> {
    const record = await this.#find(taskId);
    const meta = await metaOf(record);
    if (record.instanceId !== this.#options.instanceId && !ownerIsGone(meta))
      throw new Error(`Cannot ${act} a task owned by another Pi instance`);
    return this.#running(record, meta);
  }

  async #read(records: readonly TaskRecord[]): Promise<TaskSummary[]> {
    const tasks = await Promise.all(records.map((record) => orUndefined(this.#reader.read(record))));
    return tasks.filter((task) => task !== undefined).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** A terminal that is gone means that the task ended meanwhile. */
  async #whileRunning<T>(taskId: string, act: Promise<T>): Promise<T> {
    try {
      return await act;
    } catch (error) {
      throw isAbsent(error) ? new Error(`Task is not running: ${taskId}`) : error;
    }
  }

  async #announceEnd({ record }: RunningTask): Promise<void> {
    if (!this.#supervisor.get(record.taskId) || !(await record.result())) return;
    if (!this.#supervisor.release(record.taskId)) return;
    this.emit("changed");
    this.emit("ended", await this.#reader.read(record));
  }
}
