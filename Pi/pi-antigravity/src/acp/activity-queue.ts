import { Timer } from "../system/timer.ts";

/** Hands on items in order to whoever waits for the next one. */
export class ActivityQueue<T> {
  readonly #items: T[] = [];
  readonly #waiting: ((item: T | null) => void)[] = [];
  #closed = false;

  push(item: T): void {
    if (this.#closed) return;
    const waiting = this.#waiting.shift();
    if (waiting) waiting(item);
    else this.#items.push(item);
  }

  /** The next item, or null once the queue is closed or nothing came within `ms`; what comes later waits its turn. */
  next(ms?: number): Promise<T | null> {
    const item = this.#items.shift();
    if (item !== undefined) return Promise.resolve(item);
    if (this.#closed || (ms !== undefined && ms <= 0)) return Promise.resolve(null);
    return new Promise((resolve) => {
      const timer = new Timer();
      const take = (next: T | null): void => {
        timer.stop();
        resolve(next);
      };
      this.#waiting.push(take);
      if (ms !== undefined)
        timer.after(ms, () => {
          this.#waiting.splice(this.#waiting.indexOf(take), 1);
          resolve(null);
        });
    });
  }

  close(): void {
    this.#closed = true;
    for (const take of this.#waiting.splice(0)) take(null);
  }
}
