/** Resolves after `ms`, without keeping Pi running. */
export function delay(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    setTimeout(resolve, ms).unref();
  });
}

/** What the promise gives, or undefined after `ms`; the work itself goes on. */
export async function within<T>(ms: number, work: Promise<T>): Promise<T | undefined> {
  const timer = new Timer();
  const late = new Promise<undefined>((resolve) => timer.after(ms, () => resolve(undefined)));
  try {
    return await Promise.race([work, late]);
  } finally {
    timer.stop();
  }
}

/** One owner; never keeps Pi running; an error in what it runs stays here, for out of a timer it would end Pi. */
export class Timer {
  #handle: ReturnType<typeof setTimeout> | undefined;

  get running(): boolean {
    return this.#handle !== undefined;
  }

  after(ms: number, run: () => void): void {
    this.stop();
    this.#handle = setTimeout(() => {
      this.#handle = undefined;
      attempt(run);
    }, ms);
    this.#handle.unref();
  }

  every(ms: number, run: () => void): void {
    this.stop();
    this.#handle = setInterval(() => attempt(run), ms);
    this.#handle.unref();
  }

  stop(): void {
    clearTimeout(this.#handle);
    this.#handle = undefined;
  }
}

function attempt(run: () => void): void {
  try {
    run();
  } catch {
    // The next run, if any, starts afresh.
  }
}
