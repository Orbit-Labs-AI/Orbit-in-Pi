import { createHash } from "node:crypto";
import { readLocalImage } from "./assets.ts";
import { boundedDimensions } from "./raster.mjs";
import { validThumbnail, type Thumbnail } from "./thumbnails.ts";
import { deadline, WorkerQueue } from "./worker-queue.ts";

interface ImageDimensions {
  widthPx: number;
  heightPx: number;
}
interface ThumbnailCacheOptions {
  cwd: string;
  dimensions: (base64: string, mime: string) => ImageDimensions | undefined;
  onChange: () => void;
  timeoutMs?: number;
}
interface ThumbnailRequest {
  href: string;
  columns: number;
  cellAspect: number;
}

const MAX_BYTES = 8 * 1024 * 1024;
const MAX_BASE64 = 4 * Math.ceil(MAX_BYTES / 3);
const MAX_PENDING_BYTES = 24 * 1024 * 1024; // UTF-16 request storage, including the active job.
const MAX_CACHE_BYTES = 512 * 1024;
const DATA_PREFIX = /^data:(image\/(?:png|jpeg|gif|webp));base64,/i;
const JOB_TIMEOUT_MS = 5000;
const LIMITS = Object.freeze({
  attempts: 4096,
  pendingJobs: 8,
  pendingBytes: MAX_PENDING_BYTES,
  cacheEntries: 96,
  cacheBytes: MAX_CACHE_BYTES,
});

function admissibleHref(href: string): boolean {
  if (DATA_PREFIX.test(href)) return href.length <= MAX_BASE64 + 32;
  return (
    href.length <= 8192 &&
    !href.startsWith("//") &&
    !href.startsWith("\\\\") &&
    !/[\x00-\x1f\x7f]/.test(href) &&
    !(/^[a-z][a-z\d+.-]*:/i.test(href) && !href.startsWith("file:"))
  );
}

function embeddedImage(data: string): { base64: string; mime: string } {
  const prefix = DATA_PREFIX.exec(data);
  if (!prefix) throw new Error("Unsupported image.");
  const base64 = data.slice(prefix[0].length);
  const padding = base64.indexOf("=");
  let padBytes = 0;
  if (base64.endsWith("==")) padBytes = 2;
  else if (base64.endsWith("=")) padBytes = 1;
  const byteLength = (base64.length / 4) * 3 - padBytes;
  if (
    base64.length < 4 ||
    base64.length > MAX_BASE64 ||
    base64.length % 4 !== 0 ||
    byteLength > MAX_BYTES ||
    /[^A-Za-z0-9+/=]/.test(base64) ||
    (padding >= 0 && !/^={1,2}$/.test(base64.slice(padding)))
  )
    throw new Error("Invalid image data.");
  return { base64, mime: prefix[1]!.toLowerCase() };
}

function validSize(size: ImageDimensions | undefined): size is ImageDimensions {
  return size !== undefined && size !== null && boundedDimensions(size);
}

type ThumbnailPayload = ImageDimensions & Omit<ThumbnailRequest, "href"> & { base64: string; mime: string };
export class ThumbnailCache extends WorkerQueue<ThumbnailRequest, Thumbnail, ThumbnailPayload> {
  readonly #cwd: string;
  readonly #dimensions: ThumbnailCacheOptions["dimensions"];

  constructor(options: ThumbnailCacheOptions) {
    super(LIMITS, {
      url: new URL("./thumbnail-worker.mjs", import.meta.url),
      timeoutMs: deadline(options.timeoutMs, JOB_TIMEOUT_MS),
      onChange: options.onChange,
    });
    this.#cwd = options.cwd;
    this.#dimensions = options.dimensions;
  }

  /** cellAspect = 2 * terminal cell width / height; default square half-pixels. */
  get(href: string, columns: number, cellAspect = 1, visible?: () => boolean): Thumbnail | undefined {
    if (
      this.disposed ||
      typeof href !== "string" ||
      !href ||
      !Number.isFinite(columns) ||
      columns < 1 ||
      !Number.isFinite(cellAspect) ||
      cellAspect <= 0 ||
      !admissibleHref(href)
    )
      return undefined;
    const width = Math.min(64, Math.floor(columns));
    const key = createHash("sha256").update(href).update("\0").update(`${width}:${cellAspect}`).digest("hex");
    const hit = this.cache.entry(key);
    if (hit) return hit.value ?? undefined;
    this.enqueue({ href, columns: width, cellAspect }, key, href.length * 2, { visible });
    return;
  }

  status() {
    return this.counts();
  }

  protected async prepare(request: ThumbnailRequest, signal: AbortSignal) {
    // Even embedded data and its header check must wait until get() returns.
    await Promise.resolve();
    signal.throwIfAborted();
    const data = DATA_PREFIX.test(request.href) ? request.href : await readLocalImage(request.href, this.#cwd, signal);
    request.href = "";
    signal.throwIfAborted();
    const { base64, mime } = embeddedImage(data);
    const size = this.#dimensions(base64, mime);
    if (!validSize(size)) throw new Error("Invalid image dimensions.");
    return {
      base64,
      mime,
      widthPx: size.widthPx,
      heightPx: size.heightPx,
      columns: request.columns,
      cellAspect: request.cellAspect,
    };
  }

  protected decode(request: ThumbnailRequest, { result }: Record<string, unknown>) {
    return validThumbnail(result) && result.widthPx <= request.columns ? result : undefined;
  }

  protected sizeOf(value: Thumbnail) {
    return value.pixels.byteLength;
  }
}
