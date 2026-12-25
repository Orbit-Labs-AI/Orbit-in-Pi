/** What a repaint covers, from the least to the most. */
const SCOPES = ["draft", "waiting", "all"] as const;
export type RepaintScope = (typeof SCOPES)[number];

const BURST_MS = 150;
const FRAME_MS = 32;

/** Show the first picture straight away. During a burst, invalidating Pi's streamed blocks costs a full layout. */
export class Repaint {
  readonly #paint: (scope: RepaintScope) => void;
  #scope: RepaintScope | undefined;
  #last = -Infinity;
  #first?: NodeJS.Immediate;
  #timer?: NodeJS.Timeout;

  constructor(paint: (scope: RepaintScope) => void) {
    this.#paint = paint;
  }

  request(scope: RepaintScope): void {
    const now = Date.now();
    const burst = now - this.#last < BURST_MS;
    this.#last = now;
    if (this.#scope) {
      if (SCOPES.indexOf(scope) > SCOPES.indexOf(this.#scope)) this.#scope = scope;
      return;
    }
    this.#scope = scope;
    const draw = () => {
      const due = this.#scope;
      this.cancel();
      if (due) this.#paint(due);
    };
    if (burst) this.#timer = setTimeout(draw, FRAME_MS).unref();
    else this.#first = setImmediate(draw).unref();
  }

  cancel(): void {
    clearImmediate(this.#first);
    clearTimeout(this.#timer);
    this.#first = undefined;
    this.#timer = undefined;
    this.#scope = undefined;
  }
}
