/**
 * State that outlives one load of a package: Pi loads extensions anew for /reload and every session, while the panes,
 * tasks and queues of the process go on. A value another release left behind counts only when `accepts` knows it.
 */
export function processState<T>(key: string, create: () => T, accepts: (value: unknown) => value is T): T {
  const registry: Record<symbol, unknown> = globalThis;
  const symbol = Symbol.for(key);
  const current = registry[symbol];
  if (accepts(current)) return current;
  const created = create();
  registry[symbol] = created;
  return created;
}

/** Runs jobs one after another; a job that fails does not hold up the next. */
export class JobQueue {
  #last: Promise<unknown> = Promise.resolve();

  run<T>(job: () => T | Promise<T>): Promise<T> {
    const result = this.#last.then(job, job);
    this.#last = result.catch(() => undefined);
    return result;
  }
}
