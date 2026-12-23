import { deadline, fingerprint, WorkerQueue } from "./worker-queue.ts";

export interface MathRequest {
  source: string;
  foreground: string;
  emPx: number;
  cells?: {
    mode: "inline" | "display";
    cellWidthPx: number;
    cellHeightPx: number;
    maxColumns: number;
    maxRows: number;
  };
}
export interface MathImage {
  data: string;
  widthPx: number;
  heightPx: number;
  columns?: number;
  rows?: number;
  baselinePx?: number;
}
const LIMITS = Object.freeze({
  sourceChars: 8192,
  pendingJobs: 32,
  pendingBytes: 256_000,
  cacheEntries: 96,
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
    within(request.emPx, 8, 64)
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
  if (request.cells === undefined) return result;
  const cells = cellsSnapshot(request.cells);
  if (!cells) return undefined;
  result.cells = cells;
  return result;
}

function validImage(value: unknown): value is MathImage {
  if (!value || typeof value !== "object") return false;
  const { data, widthPx, heightPx, columns, rows, baselinePx } = value as Partial<MathImage>;
  return (
    typeof data === "string" &&
    data.length > 0 &&
    data.length <= 2_666_668 &&
    typeof widthPx === "number" &&
    Number.isInteger(widthPx) &&
    within(widthPx, 1, 8192) &&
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
    limits: { cacheEntries?: number; cacheBytes?: number } = {},
  ) {
    super(
      {
        ...LIMITS,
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

  get(request: MathRequest, visible?: () => boolean): MathImage | undefined {
    if (this.disposed) return;
    const copy = snapshot(request);
    if (!copy) return;
    const { key, bytes } = fingerprint(copy);
    const hit = this.cache.entry(key);
    if (hit) return hit.value ? { ...hit.value } : undefined;
    this.enqueue(copy, key, bytes, { visible });
    return;
  }

  prewarm() {
    this.ensureWorker();
  }
  readmit() {
    this.readmitAfterResize();
  }

  status() {
    return { ...this.diagnostics(), limits: { ...LIMITS, ...this.limits, timeoutMs: this.timeoutMs } };
  }

  protected decode(_request: MathRequest, { result }: Record<string, unknown>) {
    return validImage(result) ? result : undefined;
  }

  protected sizeOf(value: MathImage) {
    return value.data.length;
  }

  protected override failed(key: string) {
    this.cache.set(key, null, 0);
  }
}
