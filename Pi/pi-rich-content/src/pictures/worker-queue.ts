import { createHash } from "node:crypto";
import { Worker } from "node:worker_threads";
import { ByteCache, recordAttempt } from "../files/byte-cache.mjs";

export interface Priority {
  group?: string;
  visible?: () => boolean;
  idleOnly?: boolean;
}
interface Job<R> extends Priority {
  id: number;
  key: string;
  bytes: number;
  request: R;
  started: number;
  controller?: AbortController;
}

interface Limits {
  pendingJobs: number;
  pendingBytes: number;
  cacheEntries: number;
  cacheBytes: number;
  attempts?: number;
  consecutiveTimeouts?: number;
}

interface WorkerOptions {
  url: URL;
  timeoutMs: number;
  onChange: () => void;
  now?: () => number;
  retireMs?: number;
  replyType?: string;
}

export function deadline(value: number | undefined, max: number) {
  return value !== undefined && Number.isFinite(value) ? Math.max(1, Math.min(max, value)) : max;
}

// Hash only the validated snapshot. No source, paths or environment in keys or diagnostics.
export function fingerprint(request: object) {
  const serialized = JSON.stringify(request);
  return { key: createHash("sha256").update(serialized).digest("hex"), bytes: serialized.length * 2 };
}

const SHUTDOWN_MS = 4000;

// The queue owns a request from admission through preparation and worker reply, including abort and retirement.
export abstract class WorkerQueue<R, V, Payload = R> {
  protected readonly limits: Limits;
  readonly #options: WorkerOptions;
  readonly #queue: Job<R>[] = [];
  readonly #pending = new Set<string>();
  protected readonly cache: ByteCache<V | null>;
  protected disposed = false;
  protected disabled = false;
  protected timeoutMs: number;
  protected worker?: Worker;
  protected retiring?: Promise<void>;
  private active?: Job<R>;
  private attempted = new Set<string>();
  #timer?: ReturnType<typeof setTimeout>;
  #preparing?: Promise<void>;
  #cleanupError?: Error;
  #foreground = 0;
  private pendingBytes = 0;
  #nextId = 0;
  #completed = 0;
  #failures = 0;
  #workerStarts = 0;
  #lastJobMs?: number;
  #timeouts = 0;
  #consecutiveTimeouts = 0;

  constructor(limits: Limits, options: WorkerOptions) {
    this.limits = limits;
    this.#options = options;
    this.timeoutMs = options.timeoutMs;
    this.cache = new ByteCache(limits.cacheEntries, limits.cacheBytes);
  }

  protected abstract prepare(request: R, signal: AbortSignal): Payload | Promise<Payload>;
  protected abstract decode(request: R, reply: Record<string, unknown>): V | undefined;
  protected abstract sizeOf(value: V): number;
  protected failed?(key: string, request: R, problem: unknown): void;

  protected now() {
    return this.#options.now?.() ?? performance.now();
  }

  protected enqueue(request: R, key: string, bytes: number, priority: Priority = {}): void {
    if (this.disabled || this.disposed || this.#pending.has(key) || this.attempted.has(key)) return;
    if (priority.idleOnly && this.#pending.size) return;
    const { pendingJobs, pendingBytes, attempts } = this.limits;
    const at = priority.group ? this.#queue.findIndex((job) => job.group === priority.group) : -1;
    const previous = this.#queue[at];
    if (previous) {
      this.#release(previous);
      this.#queue.splice(at, 1);
      this.attempted.delete(previous.key);
    }
    const full = () => this.#pending.size >= pendingJobs || this.pendingBytes + bytes > pendingBytes;
    if (full() && priority.visible?.()) {
      // Never displace the oldest waiter. A displaced row can ask again on the next completion.
      const index = this.#queue.findLastIndex((job, i) => i > 0 && !job.visible?.());
      const displaced = this.#queue[index];
      if (displaced && this.pendingBytes - displaced.bytes + bytes <= pendingBytes) {
        this.#release(displaced);
        this.attempted.delete(displaced.key);
        this.#queue.splice(index, 1);
      }
    }
    if (full()) return;
    if (attempts) recordAttempt(this.attempted, key, attempts, this.#pending);
    this.#pending.add(key);
    this.pendingBytes += bytes;
    this.#queue.splice(previous ? at : this.#queue.length, 0, {
      ...priority,
      id: ++this.#nextId,
      key,
      bytes,
      request,
      started: 0,
    });
    this.#pump();
  }

  protected readmitAfterResize() {
    this.attempted = new Set(this.#pending);
  }

  #notify() {
    if (this.disposed) return;
    try {
      this.#options.onChange();
    } catch {
      // A closing UI must not prevent cleanup.
    }
  }

  protected createWorker(url: URL): Worker {
    return new Worker(url, {
      resourceLimits: { maxOldGenerationSizeMb: 128 },
      stdout: true,
      stderr: true,
    });
  }

  protected async closeWorker(worker: Worker): Promise<void> {
    await worker.terminate();
  }

  protected ensureWorker(): Worker | undefined {
    if (this.disposed || this.disabled || this.retiring) return;
    if (this.worker) return this.worker;
    try {
      const worker = this.createWorker(this.#options.url);
      this.worker = worker;
      this.#workerStarts++;
      // Even native decoder diagnostics can include a private path or the source.
      worker.stdout?.resume();
      worker.stderr?.resume();
      worker.on("message", (message: unknown) => {
        const job = this.active;
        if (this.worker !== worker || !job || !message || typeof message !== "object") return;
        const reply = message as Record<string, unknown>;
        if (reply.id !== job.id || (this.#options.replyType && reply.type !== this.#options.replyType)) return;
        this.#consecutiveTimeouts = 0;
        this.#finish(job, this.decode(job.request, reply), reply.problem);
      });
      const failed = () => {
        if (this.worker === worker) this.#disable();
      };
      worker.on("error", failed);
      worker.on("exit", failed);
      worker.unref();
      return worker;
    } catch {
      this.#disable();
      return;
    }
  }

  // Never start another worker behind an unverified shutdown.
  protected retiringUntil(stop: Promise<unknown>) {
    let timer: ReturnType<typeof setTimeout>;
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("Renderer shutdown timed out.")),
        deadline(this.#options.retireMs, SHUTDOWN_MS),
      );
    });
    this.retiring = Promise.race([stop, limit])
      .then(
        () => {
          this.#cleanupError = undefined;
        },
        (error) => {
          this.#cleanupError = error instanceof Error ? error : new Error("Renderer cleanup failed.");
          this.#disable();
        },
      )
      .finally(() => {
        clearTimeout(timer);
        this.retiring = undefined;
        this.#pump();
      });
  }

  #retire() {
    if (this.retiring) return;
    const worker = this.worker,
      preparing = this.#preparing;
    if (!worker && !preparing) return;
    this.worker = undefined;
    this.retiringUntil(Promise.all([preparing, worker && Promise.resolve().then(() => this.closeWorker(worker))]));
  }

  #pump() {
    if (this.active || this.#preparing || this.retiring || this.disposed || this.disabled || !this.#queue.length)
      return;
    // At least every fourth job belongs to the oldest waiter, even during continuous scrolling.
    const best = this.#foreground < 3 ? this.#queue.findIndex((job) => job.visible?.()) : -1;
    this.#foreground = best > 0 ? this.#foreground + 1 : 0;
    const [job] = this.#queue.splice(Math.max(0, best), 1);
    if (!job) return;
    this.active = job;
    job.started = this.now();
    job.controller = new AbortController();
    this.#timer = setTimeout(() => {
      if (this.active !== job) return;
      this.#timeouts++;
      this.#consecutiveTimeouts++;
      this.#retire();
      if (this.#consecutiveTimeouts >= (this.limits.consecutiveTimeouts ?? Infinity)) this.#disable();
      else this.#finish(job, undefined, "time");
    }, this.timeoutMs);
    this.#timer.unref();
    try {
      const payload = this.prepare(job.request, job.controller.signal);
      if (!(payload instanceof Promise)) return this.#send(job, payload);
      this.#preparing = payload
        .then(
          (request) => this.#send(job, request),
          (error) => this.#finish(job, undefined, error),
        )
        .finally(() => {
          this.#preparing = undefined;
          this.#pump();
        });
    } catch (error) {
      this.#finish(job, undefined, error);
    }
  }

  #send(job: Job<R>, request: Payload) {
    if (this.active !== job) return;
    try {
      this.ensureWorker()?.postMessage({ type: "render", id: job.id, request });
    } catch {
      this.#disable();
    }
  }
  #release(job: Job<R>) {
    this.#pending.delete(job.key);
    this.pendingBytes -= job.bytes;
    job.controller?.abort();
  }

  #finish(job: Job<R>, value?: V, reason?: unknown) {
    if (this.active !== job) return;
    clearTimeout(this.#timer);
    this.active = undefined;
    this.#lastJobMs = Math.max(0, this.now() - job.started);
    this.#release(job);
    if (value !== undefined) {
      this.cache.set(job.key, value, this.sizeOf(value));
      this.#completed++;
    } else {
      this.failed?.(job.key, job.request, reason);
      this.#failures++;
    }
    this.#pump();
    this.#notify();
  }

  #cancel(failed: boolean) {
    clearTimeout(this.#timer);
    this.#retire();
    const jobs = this.#queue.splice(0);
    if (this.active) jobs.push(this.active);
    this.active = undefined;
    for (const job of jobs) {
      this.#release(job);
      if (failed) this.failed?.(job.key, job.request, "stopped");
    }
    if (failed) this.#failures += jobs.length;
  }

  #disable() {
    if (this.disabled || this.disposed) return;
    this.disabled = true;
    this.#cancel(true);
    this.#notify();
  }

  protected get bytes() {
    return this.cache.bytes;
  }

  protected counts() {
    return {
      pending: this.#pending.size,
      cached: this.cache.size,
      completed: this.#completed,
      failures: this.#failures,
    };
  }

  protected diagnostics() {
    return {
      ...this.counts(),
      queued: this.#queue.length,
      active: Boolean(this.active),
      pendingBytes: this.pendingBytes,
      cachedBytes: this.bytes,
      attempted: this.attempted.size,
      lastJobMs: this.#lastJobMs === undefined ? undefined : Math.round(this.#lastJobMs * 10) / 10,
      timeouts: this.#timeouts,
      workerStarts: this.#workerStarts,
      worker: Boolean(this.worker),
      disabled: this.disabled,
      retiring: Boolean(this.retiring),
      disposed: this.disposed,
    };
  }

  clear() {
    this.#cancel(false);
    this.attempted.clear();
    this.cache.clear();
    if (!this.#cleanupError && !this.disposed) {
      this.disabled = false;
      this.#consecutiveTimeouts = 0;
    }
    this.#notify();
  }

  async dispose(): Promise<void> {
    if (!this.disposed) {
      this.disposed = true;
      this.#options.onChange = () => {};
      this.clear();
    }
    await this.retiring;
    if (this.#cleanupError) throw this.#cleanupError;
  }
}
