import { recordAttempt } from "../files/byte-cache.mjs";

export interface Priority {
  group?: string;
  visible?: () => boolean;
  idleOnly?: boolean;
}
export interface Job<R> extends Priority {
  key: string;
  request: R;
  bytes: number;
  work: number;
  isolated?: boolean;
}
export interface Budget {
  pendingWork: number;
  pendingBytes: number;
  attempts?: number;
  /** What one batch may cost: of what is on screen, and of the rest. */
  batchWork?: number;
  backfillWork?: number;
}

/** After so many batches from elsewhere the oldest waiter has its turn. */
const MAX_PASSED = 3;

// Admission includes the active batch. A deferred row has no tombstone: the next repaint can ask for it again.
export class RenderBacklog<R> {
  readonly #budget: Budget;
  /** In the order they were last asked for. */
  #queued = new Map<string, Job<R>>();
  readonly #pending = new Map<string, Job<R>>();
  readonly attempted = new Set<string>();
  #passed = 0;
  #work = 0;
  #bytes = 0;
  #deferred = 0;

  constructor(budget: Budget) {
    this.#budget = budget;
  }

  get size() {
    return this.#pending.size;
  }

  add(job: Job<R>): "added" | "waiting" | undefined {
    const { key, group, bytes, work } = job;
    const known = this.#pending.get(key);
    if (known) {
      if (job.visible?.()) known.visible = job.visible;
      if (this.#queued.delete(key)) this.#queued.set(key, known);
      return "waiting";
    }
    if (this.attempted.has(key) || (job.idleOnly && this.size)) return;
    const { pendingWork, pendingBytes, attempts } = this.#budget;
    if (bytes > pendingBytes || work > pendingWork) return;
    if (group) for (const other of this.#queued.values()) if (other.group === group) this.#withdraw(other);
    let excessWork = this.#work + work - pendingWork,
      excessBytes = this.#bytes + bytes - pendingBytes;
    if (excessWork > 0 || excessBytes > 0) {
      const displaced: Job<R>[] = [];
      // Preserve the oldest waiter and displace nothing unless the whole request will fit.
      if (job.visible?.()) {
        for (const other of [...this.#queued.values()].slice(1)) {
          if (excessWork <= 0 && excessBytes <= 0) break;
          if (other.visible?.()) continue;
          displaced.push(other);
          excessWork -= other.work;
          excessBytes -= other.bytes;
        }
      }
      if (excessWork > 0 || excessBytes > 0) {
        this.#deferred++;
        return "waiting";
      }
      for (const other of displaced) this.#withdraw(other);
      this.#deferred += displaced.length;
    }
    if (attempts) recordAttempt(this.attempted, key, attempts, this.#pending);
    this.#pending.set(key, job);
    this.#work += work;
    this.#bytes += bytes;
    this.#queued.set(key, job);
    return "added";
  }

  #withdraw(job: Job<R>) {
    this.#queued.delete(job.key);
    this.release(job);
    this.attempted.delete(job.key);
  }

  release(job: Job<R>) {
    this.#pending.delete(job.key);
    this.#bytes -= job.bytes;
    this.#work -= job.work;
  }

  // What is on screen goes first and on its own. The rest goes from the latest up, the way the user scrolls back through a
  // long chat, and in small batches: what a scroll brings into view waits for one of them.
  take(capacity: number) {
    const waiting = [...this.#queued.values()];
    const [oldest] = waiting;
    if (!oldest) return;
    const due = this.#passed >= MAX_PASSED;
    const seen = due ? [] : waiting.filter((job) => job.visible?.());
    const foreground = seen.length > 0;
    const { batchWork, backfillWork } = this.#budget;
    let left = (foreground ? batchWork : backfillWork) ?? 1;
    const jobs: Job<R>[] = [];
    for (const job of due ? [oldest] : foreground ? seen : waiting.reverse()) {
      if (jobs.length && (jobs.length >= capacity || job.work > left || job.isolated || jobs[0]!.isolated)) break;
      left -= job.work;
      jobs.push(job);
      this.#queued.delete(job.key);
    }
    this.#passed = jobs.includes(oldest) ? 0 : this.#passed + 1;
    return { jobs, foreground };
  }

  // If the worker died before reporting which request failed, isolate the unacknowledged suffix once.
  isolate(jobs: Job<R>[]) {
    for (const job of jobs) job.isolated = true;
    this.#queued = new Map([...jobs.map((job) => [job.key, job] as const), ...this.#queued]);
  }

  drain() {
    this.#passed = 0;
    const jobs = [...this.#queued.values()];
    this.#queued.clear();
    return jobs;
  }

  readmit() {
    for (const job of this.drain()) this.release(job);
    this.attempted.clear();
    for (const key of this.#pending.keys()) this.attempted.add(key);
  }

  diagnostics() {
    return {
      queued: this.#queued.size,
      pendingBytes: this.#bytes,
      pendingWork: this.#work,
      deferred: this.#deferred,
      attempted: this.attempted.size,
    };
  }
}
