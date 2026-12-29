import type { MathRequest } from "../pictures/math-cache.ts";
type Tui = Pick<typeof import("@earendil-works/pi-tui"), "renderLatex">;

export interface Preview {
  visible: boolean;
  text?: string;
}
const PENDING: Preview = { visible: false };

const MAX_PREVIEWS = 256;
const MAX_LENGTH = 512;
/** The previews of one drawing, in which no worker can answer: many messages repeat the same short formulas. */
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
    this.#inline.set(key, preview);
    return preview;
  }

  clear() {
    this.#inline.clear();
  }
}
