import { DeflatedPixels } from "../terminal/kitty-wire.ts";
import { deadline, fingerprint, WorkerQueue } from "./worker-queue.ts";

export interface MathRequest {
  source: string;
  foreground: string;
  emPx: number;
  /** The number of the first line, in an environment that numbers them. */
  number?: number;
  cells?: {
    mode: "inline" | "display";
    cellWidthPx: number;
    cellHeightPx: number;
    maxColumns: number;
    maxRows: number;
  };
}
export interface MathImage {
  data: string | DeflatedPixels;
  widthPx: number;
  heightPx: number;
  columns?: number;
  rows?: number;
  baselinePx?: number;
}
/** The picture of a formula, "waiting" while one is on its way, or nothing when there will be none. */
export type MathLookup = MathImage | "waiting" | undefined;
const LIMITS = Object.freeze({
  sourceChars: 8192,
  pendingWork: 4096,
  pendingBytes: 1_048_576,
  batchWork: 128,
  backfillWork: 32,
  backfillMs: 250,
  cacheEntries: 1024,
  idleMs: 30_000,
  cacheBytes: 16_000_000,
  attempts: 4096,
  timeoutMs: 5000,
  consecutiveTimeouts: 3,
});

const within = (value: number, min: number, max: number) => Number.isFinite(value) && value >= min && value <= max;
const below = (value: number, min: number, limit: number) => Number.isFinite(value) && value >= min && value < limit;

function validRequest(request: MathRequest): boolean {
  return (
    typeof request?.source === "string" &&
    request.source.length <= LIMITS.sourceChars &&
    Boolean(request.source.trim()) &&
    typeof request.foreground === "string" &&
    /^#[\da-f]{6}$/i.test(request.foreground) &&
    within(request.emPx, 8, 64) &&
    (request.number === undefined || (Number.isInteger(request.number) && within(request.number, 1, 9999)))
  );
}

function cellsSnapshot(cells: NonNullable<MathRequest["cells"]>): MathRequest["cells"] | undefined {
  if (
    !cells ||
    (cells.mode !== "inline" && cells.mode !== "display") ||
    !within(cells.cellWidthPx, 4, 256) ||
    !within(cells.cellHeightPx, 4, 256) ||
    !below(cells.maxColumns, 1, 298) ||
    !below(cells.maxRows, 1, 298)
  )
    return undefined;
  return {
    mode: cells.mode,
    cellWidthPx: cells.cellWidthPx,
    cellHeightPx: cells.cellHeightPx,
    maxColumns: Math.floor(cells.maxColumns),
    maxRows: Math.floor(cells.maxRows),
  };
}

function snapshot(request: MathRequest): MathRequest | undefined {
  if (!validRequest(request)) return undefined;
  const result: MathRequest = {
    source: request.source,
    foreground: request.foreground.toLowerCase(),
    emPx: request.emPx,
  };
  if (request.number !== undefined) result.number = request.number;
  if (request.cells === undefined) return result;
  const cells = cellsSnapshot(request.cells);
  if (!cells) return undefined;
  result.cells = cells;
  return result;
}

type WorkerImage = Omit<MathImage, "data"> & { data: string | Uint8Array };
function validImage(value: unknown, request: MathRequest): value is WorkerImage {
  if (!value || typeof value !== "object") return false;
  const { data, widthPx, heightPx, columns, rows, baselinePx } = value as Partial<WorkerImage>;
  return (
    (request.cells
      ? data instanceof Uint8Array &&
        data.byteLength > 0 &&
        data.byteLength <= 2_000_000 &&
        data.byteLength === data.buffer.byteLength &&
        columns !== undefined &&
        rows !== undefined
      : typeof data === "string" && data.length > 0 && data.length <= 2_666_668) &&
    typeof widthPx === "number" &&
    Number.isInteger(widthPx) &&
    within(widthPx, 1, request.cells ? 4096 : 8192) &&
    typeof heightPx === "number" &&
    Number.isInteger(heightPx) &&
    within(heightPx, 1, 4096) &&
    widthPx * heightPx <= 4_000_000 &&
    (columns === undefined || (Number.isInteger(columns) && within(columns, 1, 297))) &&
    (rows === undefined || (Number.isInteger(rows) && within(rows, 1, 297))) &&
    (baselinePx === undefined || Number.isFinite(baselinePx))
  );
}

export class MathCache extends WorkerQueue<MathRequest, MathImage> {
  constructor(
    onChange: () => void,
    timeoutMs: number = LIMITS.timeoutMs,
    limits: { cacheEntries?: number; cacheBytes?: number; idleMs?: number } = {},
  ) {
    const idleMs = deadline(limits.idleMs, LIMITS.idleMs);
    super(
      {
        ...LIMITS,
        idleMs,
        cacheEntries: deadline(limits.cacheEntries, LIMITS.cacheEntries),
        cacheBytes: deadline(limits.cacheBytes, LIMITS.cacheBytes),
      },
      {
        url: new URL("./math-worker.mjs", import.meta.url),
        timeoutMs: deadline(timeoutMs, LIMITS.timeoutMs),
        onChange,
      },
    );
  }

  protected prepare(request: MathRequest) {
    return request;
  }

  get(request: MathRequest, visible?: () => boolean, look = false): MathLookup {
    if (this.disposed) return;
    const copy = snapshot(request);
    if (!copy) return;
    const { key, bytes } = fingerprint(copy);
    const hit = look ? this.cache.peek(key) : this.cache.entry(key);
    if (hit) return hit.value ? { ...hit.value } : undefined;
    // A display commonly fills several rows; long expressions also cost more parser work.
    const work = (copy.cells?.mode === "inline" ? 1 : 4) + Math.floor(copy.source.length / 256);
    return this.enqueue(copy, key, bytes, { visible }, work) ? "waiting" : undefined;
  }

  prewarm() {
    this.prewarmWorker();
  }
  readmit() {
    this.readmitAfterResize();
  }

  status() {
    return { ...this.diagnostics(), limits: { ...LIMITS, ...this.limits, timeoutMs: this.timeoutMs } };
  }

  protected decode(request: MathRequest, result: unknown): MathImage | undefined {
    if (!validImage(result, request)) return;
    const { data, widthPx, heightPx } = result;
    return { ...result, data: typeof data === "string" ? data : new DeflatedPixels(data, widthPx, heightPx) };
  }

  protected sizeOf(value: MathImage) {
    return value.data.length;
  }

  protected override failed(key: string) {
    this.cache.set(key, null, 0);
  }
}
