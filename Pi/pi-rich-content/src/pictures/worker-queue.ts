import { createHash } from "node:crypto";
import { Worker } from "node:worker_threads";
import { ByteCache } from "../files/byte-cache.mjs";
import { RenderBacklog, type Budget, type Job, type Priority } from "./render-backlog.ts";
import { renderBatch, resultsFor } from "./worker-messages.mjs";

interface Batch<R> {
  id: number;
  jobs: Job<R>[];
  foreground: boolean;
  offset: number;
  started: number;
  controller: AbortController;
}
interface Limits extends Budget {
  cacheEntries: number;
  cacheBytes: number;
  consecutiveTimeouts?: number;
  idleMs?: number;
  backfillMs?: number;
}

interface WorkerOptions {
  url: URL;
  timeoutMs: number;
  onChange: () => void;
  now?: () => number;
  retireMs?: number;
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
  private readonly backlog: RenderBacklog<R>;
  protected readonly cache: ByteCache<V | null>;
  protected disposed = false;
  protected disabled = false;
  protected timeoutMs: number;
  protected worker?: Worker;
  protected retiring?: Promise<void>;
  private active?: Batch<R>;
  #idle?: NodeJS.Timeout;
  #redraw?: NodeJS.Timeout;
  #gathering = false;
  /** Where the pictures belong that came since the last repaint. */
  #unpainted: Job<R>["visible"][] = [];
  #unpaintedBytes = 0;
  #timer?: ReturnType<typeof setTimeout>;
  #preparing?: Promise<void>;
  #cleanupError?: Error;
  #nextId = 0;
  #completed = 0;
  #failures = 0;
  #workerStarts = 0;
  #lastJobMs?: number;
  #timeouts = 0;
  #consecutiveInterruptions = 0;

  constructor(limits: Limits, options: WorkerOptions) {
    this.limits = limits;
    this.#options = options;
    this.timeoutMs = options.timeoutMs;
    this.backlog = new RenderBacklog(limits);
    // A scheduled frame can arrive after eviction. Only a delivered picture (or a failure) may suppress another try.
    this.cache = new ByteCache(limits.cacheEntries, limits.cacheBytes, (key, value) => {
      if (value !== null) this.backlog.attempted.delete(key);
    });
  }

  protected abstract prepare(request: R, signal: AbortSignal): Payload | Promise<Payload>;
  protected abstract decode(request: R, result: unknown): V | undefined;
  protected abstract sizeOf(value: V): number;
  protected failed?(key: string, request: R, problem: unknown): void;

  protected now() {
    return this.#options.now?.() ?? performance.now();
  }

  protected enqueue(request: R, key: string, bytes: number, priority: Priority = {}, work = 1): boolean {
    if (this.disabled || this.disposed) return false;
    const admission = this.backlog.add({ ...priority, key, bytes, request, work });
    if (admission === "added" && !this.retiring) {
      // Regular terminals report no visible rows. New work during a batch means a live stream, not static history.
      if (this.active) this.active.foreground = true;
      else this.#schedule();
    }
    return admission !== undefined && !this.disabled;
  }

  #schedule() {
    // Start the worker now, but wait for Pi to lay out the bottom rows before choosing the first batch.
    if (this.limits.batchWork) {
      if (this.#gathering) return;
      this.#gathering = true;
      this.#ensureWorker();
      queueMicrotask(() => {
        this.#gathering = false;
        this.#pump();
      });
    } else this.#pump();
  }

  protected readmitAfterResize() {
    this.backlog.readmit();
  }

  // While backfilling history, let the worker get ahead of the TUI, but never past its cache, and not where the user has
  // scrolled to in the meantime.
  #changed(foreground: boolean) {
    if (
      !this.limits.backfillMs ||
      foreground ||
      !this.backlog.size ||
      this.#unpainted.length >= this.limits.cacheEntries / 2 ||
      this.#unpainted.some((visible) => visible?.()) ||
      this.#unpaintedBytes >= this.limits.cacheBytes / 2
    )
      this.#notify();
    else this.#redraw ??= setTimeout(() => this.#notify(), this.limits.backfillMs).unref();
  }

  #notify() {
    clearTimeout(this.#redraw);
    this.#redraw = undefined;
    this.#unpainted = [];
    this.#unpaintedBytes = 0;
    if (this.disposed) return;
    try {
      this.#options.onChange();
    } catch {
      // A closing UI must not prevent cleanup.
    }
  }

  protected createWorker(url: URL): Worker {
    return new Worker(url, {
      // Short-lived drawing objects own native buffers V8 cannot otherwise see.
      resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 12 },
      stdout: true,
      stderr: true,
    });
  }

  protected async closeWorker(worker: Worker): Promise<void> {
    await worker.terminate();
  }

  protected prewarmWorker() {
    this.#ensureWorker();
    this.#rest();
  }

  #rest() {
    if (!this.limits.idleMs || !this.worker || this.backlog.size) return;
    clearTimeout(this.#idle);
    this.#idle = setTimeout(() => this.#retire(), this.limits.idleMs).unref();
  }

  #ensureWorker(): Worker | undefined {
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
        if (this.worker === worker) this.#receive(message);
      });
      const failed = () => {
        if (this.worker !== worker) return;
        const batch = this.active;
        if (batch && this.limits.consecutiveTimeouts) this.#interrupted(batch, "stopped");
        else this.#disable();
      };
      worker.on("messageerror", failed);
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
    clearTimeout(this.#idle);
    if (this.retiring) return;
    const worker = this.worker,
      preparing = this.#preparing;
    if (!worker && !preparing) return;
    this.worker = undefined;
    this.retiringUntil(Promise.all([preparing, worker && Promise.resolve().then(() => this.closeWorker(worker))]));
  }

  #pump() {
    if (this.active || this.#preparing || this.retiring || this.disposed || this.disabled) return;
    const next = this.backlog.take(Math.max(1, Math.floor(this.limits.cacheEntries / 2)));
    if (!next) return this.#rest();
    clearTimeout(this.#idle);
    const batch: Batch<R> = {
      ...next,
      id: ++this.#nextId,
      started: this.now(),
      offset: 0,
      controller: new AbortController(),
    };
    this.active = batch;
    this.#watch(batch);
    try {
      const payloads = batch.jobs.map((job) => this.prepare(job.request, batch.controller.signal));
      if (payloads.every((value): value is Payload => !(value instanceof Promise))) return this.#send(batch, payloads);
      this.#preparing = Promise.all(payloads)
        .then(
          (requests) => this.#send(batch, requests),
          (error) => this.#fail(batch, error),
        )
        .finally(() => {
          this.#preparing = undefined;
          this.#pump();
        });
    } catch (error) {
      this.#fail(batch, error);
    }
  }

  #watch(batch: Batch<R>) {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      if (this.active !== batch) return;
      this.#timeouts++;
      this.#interrupted(batch, "time");
    }, this.timeoutMs).unref();
  }

  #interrupted(batch: Batch<R>, reason: string) {
    this.#retire();
    if (++this.#consecutiveInterruptions >= (this.limits.consecutiveTimeouts ?? Infinity)) return this.#disable();
    if (batch.jobs.length - batch.offset === 1) return this.#fail(batch, reason);
    this.#stop(batch);
    this.backlog.isolate(batch.jobs.slice(batch.offset));
  }

  #send(batch: Batch<R>, requests: Payload[]) {
    if (this.active !== batch) return;
    try {
      this.#ensureWorker()?.postMessage(renderBatch(batch.id, requests));
    } catch {
      this.#disable();
    }
  }

  #receive(message: unknown) {
    const batch = this.active;
    if (!batch) return;
    const replies = resultsFor(message, batch.id, batch.offset, batch.jobs.length - batch.offset);
    if (!replies) return;
    this.#consecutiveInterruptions = 0;
    for (const { result, problem } of replies) {
      const job = batch.jobs[batch.offset++]!;
      this.#settle(job, this.decode(job.request, result), problem);
    }
    if (batch.offset < batch.jobs.length) this.#watch(batch);
    else this.#finish(batch);
    this.#changed(batch.foreground);
  }

  #settle(job: Job<R>, value?: V, reason?: unknown) {
    this.backlog.release(job);
    this.#unpainted.push(job.visible);
    const cost = value === undefined ? 0 : this.sizeOf(value);
    if (value !== undefined && cost <= this.limits.cacheBytes) {
      this.cache.set(job.key, value, cost);
      this.#unpaintedBytes += cost;
      this.#completed++;
    } else {
      this.failed?.(job.key, job.request, reason);
      this.#failures++;
    }
  }

  #fail(batch: Batch<R>, reason: unknown) {
    if (this.active !== batch) return;
    for (const job of batch.jobs.slice(batch.offset)) this.#settle(job, undefined, reason);
    this.#finish(batch);
    this.#changed(batch.foreground);
  }

  #stop(batch: Batch<R>) {
    clearTimeout(this.#timer);
    this.active = undefined;
    batch.controller.abort();
  }

  #finish(batch: Batch<R>) {
    this.#lastJobMs = Math.max(0, this.now() - batch.started);
    this.#stop(batch);
    this.#pump();
  }

  #cancel(failed: boolean) {
    this.#retire();
    const jobs = this.backlog.drain();
    const batch = this.active;
    if (batch) {
      this.#stop(batch);
      jobs.push(...batch.jobs.slice(batch.offset));
    }
    for (const job of jobs) {
      if (failed) this.#settle(job, undefined, "stopped");
      else this.backlog.release(job);
    }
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
      pending: this.backlog.size,
      cached: this.cache.size,
      completed: this.#completed,
      failures: this.#failures,
    };
  }

  protected diagnostics() {
    return {
      ...this.counts(),
      ...this.backlog.diagnostics(),
      active: Boolean(this.active),
      cachedBytes: this.bytes,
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
    this.backlog.readmit();
    this.cache.clear();
    if (!this.#cleanupError && !this.disposed) {
      this.disabled = false;
      this.#consecutiveInterruptions = 0;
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
