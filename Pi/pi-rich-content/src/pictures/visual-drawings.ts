import { ByteCache } from "../files/byte-cache.mjs";
import type { Thumbnail } from "./thumbnails.ts";
import type { VisualCache } from "./visual-cache.ts";
import type { VisualPainter } from "./visual-painter.ts";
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
    options: { load: boolean; group: string; visible?: () => boolean },
  ) {
    const { columns, rows } = request;
    const thumb = this.#previews.entry(key)?.value;
    const placed = thumb && painter.paint({ thumbnail: thumb }, key, columns, rows);
    if (placed) return { bitmap: placed };
    const { load, group, visible } = options;
    const result = this.#cache.drawing(load ? { ...request, load: this.#load } : request, key, { group, visible });
    if (result.state === "error") return { problem: result.message };
    if (result.state === "loading") return {};
    const { frame } = result;
    this.#previews.set(key, frame.thumbnail, frame.thumbnail.pixels.byteLength);
    return { bitmap: painter.paint(frame, key, columns, rows) };
  }
}
