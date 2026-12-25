import { createHash } from "node:crypto";
import { JobQueue } from "../kit/process-state.ts";
import { imageSize } from "../pictures/fit-picture.ts";
import { Photo } from "../pictures/photo.ts";

type Convert = (data: string, mimeType: string) => Promise<{ data: string } | undefined>;

const MAX_IMAGES = 256;
const MAX_BYTES = 128 * 1024 * 1024;
const SQUARE_SIDE = 768;

// Keep text sharp in wide screenshots without spending more pixels than on a square thumbnail.
function previewSide(size: ReturnType<typeof imageSize>): number {
  if (!size?.widthPx || !size.heightPx) return SQUARE_SIDE;
  const { widthPx, heightPx } = size;
  const aspect = Math.max(widthPx, heightPx) / Math.min(widthPx, heightPx);
  return Math.min(1024, Math.floor(SQUARE_SIDE * Math.sqrt(aspect)));
}

/** Pictures as PNG, the only format Kitty takes; others are converted once, in the background. */
export class PngCache {
  readonly #convert: Convert;
  #active: Photo | undefined;
  readonly #queue = new JobQueue();
  #generation = 0;
  readonly #made = new Map<string, string>();
  #bytes = 0;
  readonly #pending = new Set<string>();
  /**
   * Evicted ones are not converted again on their own: with more pictures on screen than fit, each conversion would evict
   * one that the next repaint converts again, for ever. They stay text.
   */
  readonly #dropped = new Set<string>();

  constructor(convert?: Convert) {
    this.#convert =
      convert ??
      (async (data, mimeType) => {
        const active = (this.#active = new Photo());
        try {
          const side = previewSide(imageSize(data, mimeType));
          const image = await active.open({ data, mimeType }, { width: side, height: side }, true);
          return { data: image.png.toString("base64") };
        } finally {
          if (this.#active === active) this.#active = undefined;
          active.dispose();
        }
      });
  }

  get(data: string, mimeType: string, done: () => void): string | undefined {
    if (mimeType === "image/png" && data.length <= 512 * 1024) {
      const size = imageSize(data, mimeType);
      if (size && Math.max(size.widthPx, size.heightPx) <= previewSide(size)) return data;
    }
    const key = `${mimeType}:${createHash("sha1").update(data).digest("hex")}`;
    const made = this.#made.get(key);
    if (made || this.#pending.has(key) || this.#dropped.has(key)) return made;
    this.#pending.add(key);
    const generation = this.#generation;
    void this.#queue.run(async () => {
      if (this.#generation !== generation) return;
      const png = await this.#convert(data, mimeType).catch(() => undefined);
      if (this.#generation !== generation) return;
      this.#pending.delete(key);
      if (!png) {
        this.#dropped.add(key);
        return;
      }
      this.#keep(key, png.data);
      done();
    });
    return undefined;
  }

  clear(): void {
    this.#generation++;
    this.#active?.dispose();
    this.#made.clear();
    this.#bytes = 0;
    this.#pending.clear();
    this.#dropped.clear();
  }

  #keep(key: string, png: string): void {
    this.#made.set(key, png);
    this.#bytes += png.length;
    for (const [oldest, data] of this.#made) {
      if (this.#made.size <= MAX_IMAGES && (this.#bytes <= MAX_BYTES || this.#made.size === 1)) return;
      this.#made.delete(oldest);
      this.#bytes -= data.length;
      this.#dropped.add(oldest);
    }
  }
}
