import { ByteCache } from "../files/byte-cache.mjs";
import type { Thumbnail } from "./thumbnails.ts";
import type { VisualCache } from "./visual-cache.ts";
import type { VisualPainter, VisualPaintMode } from "./visual-painter.ts";
import type { VisualRequest } from "./visual-types.ts";

// The worker queue owns all waiting work, including reads. Keep only completed previews after the terminal takes the PNG.
export class Drawings {
  readonly #previews = new ByteCache<Thumbnail>(512, 6 * 1024 * 1024);
  readonly #cache: VisualCache;
  readonly #load: (href: string, signal: AbortSignal) => Promise<string>;

  constructor(cache: VisualCache, load: (href: string, signal: AbortSignal) => Promise<string>) {
    this.#cache = cache;
    this.#load = load;
  }

  clear() {
    this.#previews.clear();
  }

  paint(
    key: string,
    request: VisualRequest,
    painter: VisualPainter,
    options: { load: boolean; group: string; mode: VisualPaintMode; visible?: () => boolean },
  ) {
    const { columns, rows } = request;
    const { load, group, mode, visible } = options;
    const thumb = this.#previews.entry(key)?.value;
    const placed = thumb && painter.paint({ thumbnail: thumb }, key, columns, rows, mode);
    if (placed) return { bitmap: placed };
    const result = this.#cache.drawing(load ? { ...request, load: this.#load } : request, key, { group, visible });
    if (result.state === "error") return { problem: result.message };
    if (result.state === "loading") return {};
    const { frame } = result;
    this.#previews.set(key, frame.thumbnail, frame.thumbnail.pixels.byteLength);
    return { bitmap: painter.paint(frame, key, columns, rows, mode) };
  }
}
