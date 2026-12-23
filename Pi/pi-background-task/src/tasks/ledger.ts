import { orUndefined } from "../async.ts";
import { JobQueue } from "../kit/process-state.ts";
import type { TaskRecord } from "../records/record.ts";
import type { TaskStore } from "../records/store.ts";
import type { BranchScope } from "./scope.ts";

/** Which ends the agent still has to be told: not those a wait returned, nor those someone asked for. */
export class CompletionLedger {
  readonly #store: TaskStore;
  readonly #scope: BranchScope;
  readonly #held = new Map<string, number>();
  readonly #settled = new Set<string>();
  readonly #commits = new JobQueue();

  constructor(store: TaskStore, scope: BranchScope) {
    this.#store = store;
    this.#scope = scope;
  }

  /** While a wait holds a task, its end belongs to that wait. Call what this returns when the wait is over. */
  hold(taskIds: readonly string[]): () => void {
    for (const taskId of taskIds) this.#held.set(taskId, (this.#held.get(taskId) ?? 0) + 1);
    return () => {
      for (const taskId of taskIds) {
        const waits = (this.#held.get(taskId) ?? 0) - 1;
        if (waits > 0) this.#held.set(taskId, waits);
        else this.#held.delete(taskId);
      }
    };
  }

  async isDue(taskId: string): Promise<boolean> {
    const record = this.#store.own(taskId);
    const meta = await record.meta();
    if (!meta?.notifyOnCompletion || meta.notifiedAt !== undefined) return false;
    const stop = await record.stopRequest();
    return (!stop || stop.reason === "timed_out") && this.isStillDue(taskId);
  }

  /** The same without reading a file: ask right before telling, so that nothing changes in between. */
  isStillDue(taskId: string): boolean {
    return !this.#settled.has(taskId) && !this.#held.has(taskId) && this.#scope.shows(taskId);
  }

  settle(taskIds: readonly string[], signal?: AbortSignal): Promise<void> {
    // A wait holds its tasks until commit. Other deliveries must claim immediately.
    if (!signal) for (const id of taskIds) this.#settled.add(id);
    if (!taskIds.length) return Promise.resolve();
    return this.#commits.run(async () => {
      signal?.throwIfAborted();
      const notifiedAt = new Date().toISOString();
      const own = taskIds.map((id) => this.#store.own(id)).filter((record) => record.exists);
      const changed: TaskRecord[] = [];
      await Promise.all(
        own.map((record) =>
          orUndefined(
            record.update((meta) => {
              if (meta.notifiedAt || signal?.aborted) return meta;
              changed.push(record);
              return { ...meta, notifiedAt };
            }),
          ),
        ),
      );
      if (signal?.aborted) {
        await Promise.all(
          changed.map((record) =>
            orUndefined(
              record.update((meta) =>
                this.#settled.has(record.taskId) || meta.notifiedAt !== notifiedAt
                  ? meta
                  : { ...meta, notifiedAt: undefined },
              ),
            ),
          ),
        );
        signal.throwIfAborted();
      }
      for (const id of taskIds) this.#settled.add(id);
    });
  }
}
