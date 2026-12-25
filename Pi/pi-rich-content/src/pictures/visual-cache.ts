import { createHash } from "node:crypto";
import { Worker } from "node:worker_threads";
import { mermaidBundle } from "../files/packages.ts";
import { command } from "../identity.ts";
import { BrowserGuard, type BrowserOptions } from "./browser-guard.ts";
import { pictureProblem } from "./fit-picture.ts";
import { boundedRaster } from "./raster.mjs";
import type { Priority } from "./render-backlog.ts";
import { validThumbnail } from "./thumbnails.ts";
import { cameraGeometry } from "./visual-geometry.mjs";
import { thumbnailSize, visualRequest } from "./visual-request.mjs";
import type { VisualFrame, VisualRequest, VisualState } from "./visual-types.ts";
import { deadline, fingerprint, WorkerQueue } from "./worker-queue.ts";

export const VISUAL_LIMITS = Object.freeze({
  sourceChars: 64_000,
  inputBytes: 8 * 1024 * 1024,
  pendingWork: 8,
  idleMs: 60_000,
  pendingBytes: 24 * 1024 * 1024,
  cacheEntries: 64,
  cacheBytes: 16 * 1024 * 1024,
  negativeEntries: 128,
  negativeMs: 30_000,
  renderMs: 15_000,
  shutdownMs: 2500,
  workerMemoryMb: 192,
  consecutiveTimeouts: 3,
  outputBase64: 2_666_668,
  outputBytes: 2_000_000,
  outputSide: 4096,
  outputPixels: 4_000_000,
});
/** Why there is no drawing, in words for the user. The worker names a cause, never the source or a path. */
const PROBLEMS = Object.freeze({
  request: "its source is empty, too large or of an unknown kind",
  browser: "it needs an installed Chrome or Chromium that starts",
  mermaid: "Mermaid does not accept its source",
  unsafe: "it holds links, pictures or code, which are never drawn",
  image: "it cannot be decoded",
  time: "it took too long",
  stopped: `drawing stopped after repeated failures; ${command("repaint")} or /reload starts it again`,
});
type Problem = keyof typeof PROBLEMS;
const INVALID_KEY = createHash("sha256").update("invalid-visual-request").digest("hex");

interface VisualCacheOptions extends BrowserOptions {
  onChange: () => void;
  /** Absolute Chrome/Chromium executable for new renderer workers; empty uses discovery. */
  browser?: () => string | undefined;
  /** Test dependencies can shorten deadlines, never raise production limits. */
  createWorker?: () => Worker;
  now?: () => number;
  renderMs?: number;
  shutdownMs?: number;
  negativeMs?: number;
}
function snapshot(input: VisualRequest): VisualRequest | undefined {
  try {
    return visualRequest(input);
  } catch {
    return undefined;
  }
}

/** Canonical base64 of a bounded PNG; one full of detail has fewer pixels than the frame. */
function validFrameData(frame: VisualFrame): boolean {
  if (typeof frame.data !== "string" || !frame.data.length || frame.data.length > VISUAL_LIMITS.outputBase64)
    return false;
  const bytes = Buffer.from(frame.data, "base64");
  if (bytes.length > VISUAL_LIMITS.outputBytes || bytes.toString("base64") !== frame.data) return false;
  const size = boundedRaster(bytes, "image/png");
  return size.widthPx <= frame.widthPx && size.heightPx <= frame.heightPx;
}

function validFrame(value: unknown, request: VisualRequest): value is VisualFrame {
  try {
    if (!value || typeof value !== "object") return false;
    const frame = value as VisualFrame;
    if (frame.widthPx !== request.widthPx || frame.heightPx !== request.heightPx || !validFrameData(frame))
      return false;
    const expected = cameraGeometry(
      frame.view.naturalWidth,
      frame.view.naturalHeight,
      request.widthPx,
      request.heightPx,
      request.zoom,
      request.centerX,
      request.centerY,
    );
    if (Object.entries(expected).some(([key, value]) => frame.view[key as keyof typeof expected] !== value))
      return false;
    const size = thumbnailSize(request);
    return (
      validThumbnail(frame.thumbnail) &&
      frame.thumbnail.widthPx === size.widthPx &&
      frame.thumbnail.heightPx === size.heightPx
    );
  } catch {
    return false;
  }
}

type Job = VisualRequest & { load?: (href: string, signal: AbortSignal) => Promise<string> };
export class VisualCache extends WorkerQueue<Job, VisualFrame, VisualRequest> {
  readonly #options: VisualCacheOptions;
  readonly #shutdownMs: number;
  readonly #negativeMs: number;
  readonly #negative = new Map<string, { until: number; message: string }>();
  private record?: BrowserGuard;
  #stranded?: BrowserGuard;
  #cleanupFailures = 0;

  constructor(options: VisualCacheOptions) {
    super(VISUAL_LIMITS, {
      url: new URL("./visual-worker.mjs", import.meta.url),
      onChange: options.onChange,
      now: options.now ?? Date.now,
      timeoutMs: deadline(options.renderMs, VISUAL_LIMITS.renderMs),
    });
    this.#options = { ...options };
    this.#shutdownMs = deadline(options.shutdownMs, VISUAL_LIMITS.shutdownMs);
    this.#negativeMs = deadline(options.negativeMs, VISUAL_LIMITS.negativeMs);
  }

  #error(key: string, problem: Problem): VisualState {
    return { state: "error", key, message: PROBLEMS[problem] };
  }

  protected prepare({ load, ...request }: Job, signal: AbortSignal) {
    if (!load) return request;
    return load(request.source, signal).then((source) => visualRequest({ ...request, source }));
  }

  drawing(request: Job, key: string, priority: Priority): VisualState {
    return this.#lookup(request, key, request.source.length * 2 + 256, priority);
  }

  /** Interactive cameras leave at most one request in flight. Completion asks
   * the viewer to request its latest camera, not every intermediate wheel step. */
  getLatest(input: VisualRequest): VisualState {
    return this.get(input, true);
  }
  get(input: VisualRequest, latest = false): VisualState {
    const request = snapshot(input);
    if (!request) return this.#error(INVALID_KEY, "request");
    const { key, bytes } = fingerprint(request);
    return this.#lookup(request, key, bytes, { idleOnly: latest });
  }

  #lookup(request: Job, key: string, bytes: number, priority: Priority): VisualState {
    if (this.disposed) return this.#error(key, "stopped");
    const frame = this.cache.entry(key)?.value;
    if (frame) {
      return {
        state: "ready",
        key,
        frame: {
          ...frame,
          view: { ...frame.view },
          thumbnail: { ...frame.thumbnail, pixels: new Uint8Array(frame.thumbnail.pixels) },
        },
      };
    }
    const failed = this.#negative.get(key);
    if (failed && failed.until > this.now()) return { state: "error", key, message: failed.message };
    this.#negative.delete(key);
    this.enqueue(request, key, bytes, priority);
    return this.disabled ? this.#error(key, "stopped") : { state: "loading", key };
  }

  status() {
    return {
      ...this.diagnostics(),
      negative: this.#negative.size,
      browser: Boolean(this.worker && this.record?.owner),
      cleanupFailures: this.#cleanupFailures,
      unclosedBrowser: Boolean(this.#stranded?.owner),
      limits: {
        ...VISUAL_LIMITS,
        renderMs: this.timeoutMs,
        shutdownMs: this.#shutdownMs,
        negativeMs: this.#negativeMs,
      },
    };
  }

  protected decode(request: VisualRequest, frame: unknown) {
    return validFrame(frame, request) ? frame : undefined;
  }

  protected sizeOf(frame: VisualFrame) {
    return frame.data.length * 2 + frame.thumbnail.pixels.byteLength;
  }

  protected override failed(key: string, request: VisualRequest, reason: unknown) {
    const problem =
      reason === "browser" || reason === "time" || reason === "unsafe" || reason === "stopped" ? reason : request.kind;
    const now = this.now();
    for (const [old, { until }] of this.#negative) if (until <= now) this.#negative.delete(old);
    this.#negative.delete(key);
    this.#negative.set(key, {
      until: now + this.#negativeMs,
      message: reason instanceof Error ? pictureProblem(reason) : PROBLEMS[problem],
    });
    while (this.#negative.size > VISUAL_LIMITS.negativeEntries) {
      const oldest = this.#negative.keys().next().value;
      if (oldest === undefined) break;
      this.#negative.delete(oldest);
    }
  }
  protected override createWorker(url: URL) {
    const browser = this.#options.browser?.();
    const worker =
      this.#options.createWorker?.() ??
      new Worker(url, {
        workerData: { mermaid: mermaidBundle() },
        resourceLimits: { maxOldGenerationSizeMb: VISUAL_LIMITS.workerMemoryMb },
        stdout: true,
        stderr: true,
        env: browser ? { ...process.env, PI_RICH_CONTENT_BROWSER: browser } : process.env,
      });
    this.record = new BrowserGuard(worker, this.#options, this.#shutdownMs);
    return worker;
  }

  protected override async closeWorker() {
    const record = this.record;
    this.record = undefined;
    try {
      await record?.dispose();
    } catch (error) {
      this.#cleanupFailures++;
      if (record?.owner) this.#stranded = record;
      throw error;
    }
  }

  override clear() {
    this.#negative.clear();
    super.clear();
  }

  override async dispose() {
    // Only a subsequent dispose may retry a shutdown whose PID could not be verified.
    if (!this.retiring && this.#stranded) {
      this.record = this.#stranded;
      this.#stranded = undefined;
      this.retiringUntil(this.closeWorker());
    }
    await super.dispose();
    this.#options.onChange = () => {};
    if (this.#stranded?.owner) throw new Error("Visual browser cleanup could not be verified.");
  }
}
