/** What a repaint covers, from the least to the most. */
const SCOPES = ["draft", "waiting", "all"] as const;
export type RepaintScope = (typeof SCOPES)[number];

const GATHER_MS = 32;

/** Repaints gather for a moment, so a hundred formulas that finish together make one frame. */
export class Repaint {
  readonly #paint: (scope: RepaintScope) => void;
  #scope: RepaintScope | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(paint: (scope: RepaintScope) => void) {
    this.#paint = paint;
  }

  request(scope: RepaintScope): void {
    if (!this.#scope || SCOPES.indexOf(scope) > SCOPES.indexOf(this.#scope)) this.#scope = scope;
    this.#timer ??= setTimeout(() => {
      const due = this.#scope;
      this.cancel();
      if (due) this.#paint(due);
    }, GATHER_MS).unref();
  }

  cancel(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#scope = undefined;
  }
}
