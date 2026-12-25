import type { MathRequest } from "../pictures/math-cache.ts";
type Tui = Pick<typeof import("@earendil-works/pi-tui"), "renderLatex">;

export interface Preview {
  visible: boolean;
  text?: string;
}
const PENDING: Preview = { visible: false };

// No worker reply can arrive in the middle of a synchronous drawing. Many messages repeat the same short inline math.
const MAX_PREVIEWS = 256;
const MAX_LENGTH = 512;
export class PendingMath {
  readonly #inline = new Map<string, Preview>();

  get(key: string): Preview | undefined {
    return this.#inline.get(key);
  }

  preview(tui: Tui, request: MathRequest, key: string, visible: boolean): Preview {
    const existing = this.#inline.get(key);
    if (existing) {
      existing.visible ||= visible;
      return existing;
    }
    if (request.cells?.mode !== "inline" || request.source.length > MAX_LENGTH || this.#inline.size >= MAX_PREVIEWS)
      return PENDING;
    const preview: Preview = { visible, text: tui.renderLatex(request.source) };
    if (!this.#inline.size) queueMicrotask(() => this.clear());
    this.#inline.set(key, preview);
    return preview;
  }

  clear() {
    this.#inline.clear();
  }
}
