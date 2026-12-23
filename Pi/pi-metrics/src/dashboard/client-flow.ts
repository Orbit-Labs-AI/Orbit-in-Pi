/**
 * Flow control for one dashboard client. Deltas stop once the client's unsent backlog passes the limit, and it gets
 * one fresh snapshot instead when it catches up. While a snapshot drains, the limit grows by the snapshot's size, so
 * a snapshot larger than the limit does not itself trigger the next resync; resyncs are at most one per interval.
 */
export class ClientFlow {
  readonly #limit: number;
  readonly #intervalMs: number;
  readonly #now: () => number;
  #allowance: number;
  #lastResyncAt = Number.NEGATIVE_INFINITY;
  #resyncNeeded = false;

  constructor(limit: number, intervalMs: number, now: () => number = Date.now) {
    this.#limit = limit;
    this.#intervalMs = intervalMs;
    this.#now = now;
    this.#allowance = limit;
  }

  get resyncNeeded(): boolean {
    return this.#resyncNeeded;
  }

  /** Whether a delta may go out with `backlog` bytes still unsent; a refused delta makes the client due for a resync. */
  acceptDelta(backlog: number): boolean {
    if (this.#resyncNeeded) return false;
    if (backlog <= this.#allowance) return true;
    this.#resyncNeeded = true;
    return false;
  }

  /** Milliseconds until a due resync may be sent with `backlog` bytes unsent: 0 now, null while the client is still behind or nothing is due. */
  resyncDelay(backlog: number): number | null {
    if (!this.#resyncNeeded || backlog > this.#limit) return null;
    return Math.max(0, this.#lastResyncAt + this.#intervalMs - this.#now());
  }

  /** A snapshot of `bytes` went out. */
  sentSnapshot(bytes: number): void {
    this.#resyncNeeded = false;
    this.#lastResyncAt = this.#now();
    this.#allowance = this.#limit + bytes;
  }

  /** The client's backlog emptied. */
  drained(): void {
    this.#allowance = this.#limit;
  }
}
