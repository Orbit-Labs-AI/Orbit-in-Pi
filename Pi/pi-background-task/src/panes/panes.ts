import { isRecord } from "../kit/json.ts";
import { processState } from "../kit/process-state.ts";
import type { PaneProgram, RexClient } from "../kit/rex/client.ts";
import { presentBlocks } from "../kit/rex/layout.ts";
import type { SavedPanes } from "../kit/rex/saved.ts";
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

export const paneIsOpen = (taskId: string): boolean => shared().panes.has(taskId);

interface PaneOptions {
  readonly saved: SavedPanes | undefined;
  changed(): void;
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

  /** The panes stay when Pi begins another session, and after a restart of Rex that one looks after them. */
  follow(): void {
    const { saved } = this.#options;
    if (saved) for (const [taskId, block] of shared().panes) this.#strip.mark(block, saved.mark({ key: taskId }));
  }

  async restore(
    find: (id: string) => Promise<TaskSummary | undefined> | undefined,
    current: () => boolean,
  ): Promise<void> {
    const { saved } = this.#options;
    if (!saved) return;
    await this.#queued(async () => {
      for (const { key, block } of await saved.leftovers(this.#rex)) {
        if (!current()) return;
        try {
          const task = await find(key);
          if (!current()) return;
          if (task && (await this.#open(task, block, current))) {
            this.#options.changed();
            continue;
          }
        } catch (error) {
          this.#warn(error);
        }
        if (current()) await saved.discard(this.#rex, block).catch(this.#warn);
      }
    });
  }

  async open(task: TaskSummary): Promise<boolean> {
    const opened = await this.#queued(() => this.#open(task));
    if (opened) this.#options.changed();
    return opened ?? false;
  }

  /** False means there is no pane to show the output in. The user can still see it in the panel. */
  async toggle(task: TaskSummary): Promise<boolean> {
    const changed = await this.#queued(async () => {
      const { taskId } = task;
      if (paneIsOpen(taskId)) {
        const closed = await this.#strip.exclusively(async () => {
          const panes = await this.#present();
          const block = panes.get(taskId);
          if (block) return (await this.#strip.close(block)) && panes.delete(taskId);
          return undefined;
        });
        if (closed !== undefined) return closed;
      }
      return this.#open(task);
    });
    if (changed) this.#options.changed();
    return changed ?? false;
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
    if (closed) this.#options.changed();
    return closed ?? 0;
  }

  async count(): Promise<number> {
    return (await this.#queued(async () => (await this.#present()).size)) ?? 0;
  }

  async #open(task: TaskSummary, old?: string, current = () => true): Promise<boolean> {
    const attach = await this.#options.attach(task);
    if (!attach) return false;
    const program = { ...attach, mark: this.#options.saved?.mark({ key: task.taskId }) };
    return this.#strip.exclusively(async () => {
      const panes = await this.#present();
      if (!current() || panes.has(task.taskId) || panes.size >= MAX_PANES) return false;
      const block = old ? await this.#strip.replace(old, program) : await this.#strip.open(program);
      panes.set(task.taskId, block);
      return true;
    });
  }

  /** The panes that are still there. Those from before a /reload join the strip again. */
  async #present(): Promise<Map<string, string>> {
    const blocks = presentBlocks(await this.#rex.view());
    const { panes } = shared();
    for (const [taskId, block] of panes) {
      if (blocks.has(block)) continue;
      this.#options.saved?.forget(block);
      panes.delete(taskId);
    }
    await this.#strip.adopt(panes.values());
    return panes;
  }

  readonly #warn = (error: unknown): undefined => {
    this.#options.warn(`Task panes: ${errorMessage(error)}`);
  };

  /**
   * One after another, in the order they were asked for. Not in the strip's queue, which all packages share: a tmux that
   * hangs would hold up their panes too. A failure is told and does not hold up the next.
   */
  #queued<T>(job: () => Promise<T>): Promise<T | undefined> {
    const state = shared();
    const run = state.queue.then(job, job).catch(this.#warn);
    state.queue = run;
    return run;
  }
}
