import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { isAlive, stoppedStatus } from "../protocol.mjs";
import type { TaskRecord } from "../records/record.ts";
import type { StopReason } from "../records/task.ts";
import { isRunner, ProcessGroup } from "../terminal/processes.ts";
import type { Inspection, TaskTerminal } from "../terminal/terminal.ts";

/** Also used by a Pi from before a package update, so the runner keeps this path. */
export const RUNNER = fileURLToPath(new URL("../runner.mjs", import.meta.url));

/** How long a runner's pid stands for its terminal before tmux is asked again: pids are reused. */
const RUNNER_TRUST_MS = 60_000;
const INTERRUPT_MS = 1_500;
/** How long a process group has between SIGTERM and SIGKILL; less where it was asked before, or nobody will wait. */
const GRACE_MS = 500;
const SHORT_GRACE_MS = 200;

export class RunningTask {
  readonly record: TaskRecord;
  readonly terminal: TaskTerminal;
  #runner: { readonly pid: number; readonly seenAt: number } | undefined;

  constructor(record: TaskRecord, terminal: TaskTerminal, runner?: number, remembered?: number) {
    this.record = record;
    this.terminal = terminal;
    if (remembered) this.#runner = { pid: remembered, seenAt: -Infinity };
    this.#see(runner);
  }

  /** Whether the runner's process is there. Looking costs nothing, while asking tmux starts a process. */
  get runnerSeen(): boolean {
    const pid = this.#seenWithin(RUNNER_TRUST_MS);
    return pid !== undefined && isAlive(pid);
  }

  /**
   * The runner leads the group of all the command started, which keeps this id when the runner is gone. tmux is asked
   * about a running task again after RUNNER_TRUST_MS: an answer twice as old is about one that nobody followed.
   */
  get #leader(): number | undefined {
    return this.#seenWithin(2 * RUNNER_TRUST_MS);
  }

  async isRunning(inspection?: Inspection): Promise<boolean> {
    if (this.runnerSeen) return true;
    try {
      const runner = await this.#lookup(inspection);
      if (runner === undefined) return inspection === undefined && (await this.terminal.exists());
      if (this.#runner && runner !== this.#runner.pid) return false;
      this.#see(runner);
      return true;
    } catch {
      // A failed query says nothing about a running command.
      return true;
    }
  }

  /** Ends what outlived a runner that was killed, such as a command that ignores SIGHUP. */
  async endRest(): Promise<void> {
    await ProcessGroup.of(this.#leader)?.stop(SHORT_GRACE_MS);
  }

  async stop(reason: StopReason, force: boolean): Promise<void> {
    const runner = await this.#confirm();
    this.record.requestStop(reason);
    // Before anything ends. Background jobs (nohup, &) ignore Ctrl+C, and what ignores SIGHUP outlives its terminal:
    // such commands ran on while the task read as cancelled.
    const group = ProcessGroup.of(this.#leader, runner !== undefined ? () => this.#lookup() : undefined);
    const ended = !force && runner !== undefined && group !== undefined && (await this.#interrupt());
    const signal = await group?.stop(ended || force ? SHORT_GRACE_MS : GRACE_MS);
    if (!ended) await this.#close(reason, signal);
  }

  async #lookup(inspection?: Inspection): Promise<number | undefined> {
    const pid = await this.terminal.leader(inspection);
    if (pid !== undefined || !this.#runner) return pid;
    return (await isRunner(this.#runner.pid, RUNNER, this.record.folder)) ? this.#runner.pid : undefined;
  }

  async #confirm(): Promise<number | undefined> {
    const pid = await this.#lookup();
    if (pid !== undefined && this.#runner && pid !== this.#runner.pid)
      throw new Error(`Task runner changed: ${this.record.taskId}`);
    if (pid === undefined && this.#runner && isAlive(this.#runner.pid) && (await this.terminal.exists()))
      throw new Error(`Cannot verify the task runner: ${this.record.taskId}`);
    this.#see(pid);
    return pid;
  }

  async #interrupt(): Promise<boolean> {
    try {
      await this.terminal.send(undefined, ["C-c"]);
    } catch {
      return false;
    }
    return this.#endsWithin(INTERRUPT_MS);
  }

  /** Records the end when the runner could not. */
  async #close(reason: StopReason, signal: NodeJS.Signals = "SIGHUP"): Promise<void> {
    await this.#confirm();
    try {
      await this.terminal.close();
    } catch (error) {
      if (!this.record.ended && (await this.terminal.exists())) throw error;
    }
    if (await this.#endsWithin(50)) return;
    if ((await this.#lookup()) !== undefined || (await this.terminal.exists()))
      throw new Error(`Task is still running: ${this.record.taskId}`);
    const startedAt = (await this.record.meta())?.startedAt;
    this.record.finish({ status: stoppedStatus(reason), exitCode: null, signal, startedAt, reason });
  }

  /** Whether the runner records the end in time. One that is gone will not: Ctrl+C can hit it while it still starts. */
  async #endsWithin(ms: number): Promise<boolean> {
    const deadline = Date.now() + ms;
    const gone = (): boolean => this.#runner !== undefined && !isAlive(this.#runner.pid);
    while (!this.record.ended && !gone() && Date.now() < deadline) await delay(25);
    return this.record.ended;
  }

  #seenWithin(ms: number): number | undefined {
    if (!this.#runner) return;
    const age = Date.now() - this.#runner.seenAt;
    return age >= 0 && age < ms ? this.#runner.pid : undefined;
  }

  #see(pid: number | undefined): void {
    if (pid !== undefined) this.#runner = { pid, seenAt: Date.now() };
  }
}
