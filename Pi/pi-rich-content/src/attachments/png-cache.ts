import { createHash } from "node:crypto";
import { convertToPng } from "@earendil-works/pi-coding-agent";

const MAX_IMAGES = 256;
/** A 730 KB photo makes 5 MB of base64. */
const MAX_BYTES = 128 * 1024 * 1024;

/** Pictures as PNG, the only format Kitty takes; others are converted once, in the background. */
export class PngCache {
  readonly #convert: typeof convertToPng;
  readonly #made = new Map<string, string>();
  #bytes = 0;
  readonly #pending = new Set<string>();
  /**
   * Evicted ones are not converted again on their own: with more pictures on screen than fit, each conversion would evict
   * one that the next repaint converts again, for ever. They stay text.
   */
  readonly #dropped = new Set<string>();

  constructor(convert: typeof convertToPng = convertToPng) {
    this.#convert = convert;
  }

  get(data: string, mimeType: string, done: () => void): string | undefined {
    if (mimeType === "image/png") return data;
    const key = `${mimeType}:${createHash("sha1").update(data).digest("hex")}`;
    const made = this.#made.get(key);
    if (made || this.#pending.has(key) || this.#dropped.has(key)) return made;
    this.#pending.add(key);
    void this.#convert(data, mimeType)
      .then((png) => {
        if (!this.#pending.delete(key) || !png) return;
        this.#keep(key, png.data);
        done();
      })
      .catch(() => this.#pending.delete(key));
    return undefined;
  }

  clear(): void {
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
