import { IDENTITY } from "../identity.ts";
import { isRecord } from "../kit/json.ts";
import { slash } from "../kit/package.ts";
import { processState } from "../kit/process-state.ts";
import type { PaneProgram, RexClient } from "../kit/rex/client.ts";
import { presentBlocks } from "../kit/rex/layout.ts";
import { SideStrip } from "../kit/rex/strip.ts";
import { errorMessage } from "../kit/text.ts";
import type { TaskSummary } from "../tasks/summary.ts";

const MAX_PANES = 8;

interface PaneState {
  readonly panes: Map<string, string>;
  queue: Promise<unknown>;
}

const isPaneState = (value: unknown): value is PaneState =>
  isRecord(value) && value.panes instanceof Map && value.queue instanceof Promise;

const shared = (): PaneState =>
  processState(
    "orbit.pi-background-task.rex-panes",
    () => ({ panes: new Map<string, string>(), queue: Promise.resolve() }),
    isPaneState,
  );

interface PaneOptions {
  attach(task: TaskSummary): Promise<PaneProgram | undefined>;
  warn(message: string): void;
}

/** The Rex panes that show tasks, one for each, in the strip beside Pi that all Orbit packages share. */
export class TaskPanes {
  readonly #rex: RexClient;
  readonly #strip: SideStrip;
  readonly #options: PaneOptions;

  constructor(rex: RexClient, options: PaneOptions) {
    this.#rex = rex;
    this.#strip = new SideStrip(rex);
    this.#options = options;
  }

  async open(task: TaskSummary): Promise<boolean> {
    const opened = await this.#queued(async () => {
      const program = await this.#options.attach(task);
      return program !== undefined && this.#strip.exclusively(() => this.#place(task.taskId, program));
    });
    return opened ?? false;
  }

  async openAll(tasks: readonly TaskSummary[]): Promise<number> {
    let opened = 0;
    for (const task of tasks) opened += Number(await this.open(task));
    return opened;
  }

  async closeAll(): Promise<number> {
    const closed = await this.#queued(() =>
      this.#strip.exclusively(async () => {
        const panes = await this.#present();
        const before = panes.size;
        for (const [taskId, block] of panes) if (await this.#strip.close(block)) panes.delete(taskId);
        return before - panes.size;
      }),
    );
    return closed ?? 0;
  }

  async count(): Promise<number> {
    return (await this.#queued(async () => (await this.#present()).size)) ?? 0;
  }

  async #place(taskId: string, program: PaneProgram): Promise<boolean> {
    const panes = await this.#present();
    if (panes.has(taskId)) return false;
    if (panes.size >= MAX_PANES) {
      const off = slash(IDENTITY, "panes off");
      throw new Error(`${MAX_PANES} task panes are open; close some, or turn automatic panes off with ${off}`);
    }
    panes.set(taskId, await this.#strip.open(program));
    return true;
  }

  /** The panes that are still there. Those from before a /reload join the strip again. */
  async #present(): Promise<Map<string, string>> {
    const blocks = presentBlocks(await this.#rex.view());
    const { panes } = shared();
    for (const [taskId, block] of panes) if (!blocks.has(block)) panes.delete(taskId);
    await this.#strip.adopt(panes.values());
    return panes;
  }

  /**
   * One after another, in the order they were asked for. Not in the strip's queue, which all packages share: a tmux that
   * hangs would hold up their panes too. A failure is told and does not hold up the next.
   */
  #queued<T>(job: () => Promise<T>): Promise<T | undefined> {
    const state = shared();
    const run = state.queue.then(job, job).catch((error: unknown) => {
      this.#options.warn(`Task panes: ${errorMessage(error)}`);
      return undefined;
    });
    state.queue = run;
    return run;
  }
}
