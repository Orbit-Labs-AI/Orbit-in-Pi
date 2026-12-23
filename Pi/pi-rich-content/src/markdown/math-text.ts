import { createHash } from "node:crypto";
import { ByteCache, recordAttempt } from "../files/byte-cache.mjs";
import type { TextMathLayout } from "./math-layout.ts";
import { layOut } from "./mathml.ts";

const MAX_SOURCE = 2048;
const CACHE_ENTRIES = 128;
const CACHE_BYTES = 512 * 1024;
const cost = (layout: TextMathLayout | undefined) =>
  192 + (layout?.lines.reduce((sum, line) => sum + 32 + line.length * 2, 0) ?? 0);
class TextMathRenderer {
  readonly #visibleWidth: (text: string) => number;
  readonly #cache = new ByteCache<TextMathLayout | undefined>(CACHE_ENTRIES, CACHE_BYTES);
  // A whole-transcript repaint should not re-parse evicted formulas on the UI thread.
  readonly #attempted = new Set<string>();
  // A message retains its own layouts across a resize, not the rest of the transcript.
  #live = new WeakMap<object, ByteCache<TextMathLayout | undefined>>();
  #disposed = false;

  constructor(visibleWidth: (text: string) => number) {
    this.#visibleWidth = visibleWidth;
  }

  render(source: string, columns: number, owner?: object): TextMathLayout | undefined {
    if (
      this.#disposed ||
      typeof source !== "string" ||
      !source ||
      source.length > MAX_SOURCE ||
      !Number.isSafeInteger(columns) ||
      columns < 1
    )
      return undefined;
    const key = createHash("sha256").update(source).digest("hex");
    let live = owner && this.#live.get(owner);
    if (owner && !live) {
      live = new ByteCache(32, 32_768);
      this.#live.set(owner, live);
    }
    const held = live?.entry(key);
    const entry = held ?? this.#layout(key, source);
    const layout = entry?.value;
    if (live && entry && !held) live.set(key, layout, cost(layout));
    return layout && layout.width <= columns ? { ...layout, lines: [...layout.lines] } : undefined;
  }

  #layout(key: string, source: string): { value: TextMathLayout | undefined } | undefined {
    const cached = this.#cache.entry(key);
    if (cached) return cached;
    if (this.#attempted.has(key)) return undefined;
    recordAttempt(this.#attempted, key, 4096);
    const layout = layOut(source, this.#visibleWidth);
    this.#cache.set(key, layout, cost(layout));
    return { value: layout };
  }

  dispose(): void {
    this.#disposed = true;
    this.#live = new WeakMap();
    this.#cache.clear();
    this.#attempted.clear();
  }
}

// Width is not part of the key: a narrow viewport must not poison a later wide render.
export function createTextMathRenderer(visibleWidth: (text: string) => number): {
  render(source: string, columns: number, owner?: object): TextMathLayout | undefined;
  dispose(): void;
} {
  return new TextMathRenderer(visibleWidth);
}
