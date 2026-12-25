import { imagesIn, LOSES_IMAGES, PLACEHOLDER } from "./kitty-wire.ts";

export type TerminalWriter = { write(text: string): void };
interface Observer {
  cleared(): void;
  drawing?(ids: ReadonlySet<number>): void;
  pixels?(): number;
}

const frames = new WeakMap<TerminalWriter, FrameWriter>();

// One scan of each Pi frame, even with separate images for formulas, diagrams, input and an open viewer.
class FrameWriter {
  readonly #terminal: TerminalWriter;
  readonly #observers = new Set<Observer>();
  readonly #original: TerminalWriter["write"];
  readonly #observed: TerminalWriter["write"];

  constructor(terminal: TerminalWriter) {
    this.#terminal = terminal;
    this.#original = terminal.write;
    this.#observed = (text) => this.#frame(text);
    terminal.write = this.#observed;
  }

  get installed() {
    return this.#terminal.write === this.#observed;
  }

  #frame(text: string) {
    const cleared = LOSES_IMAGES.test(text);
    const ids = text.includes(PLACEHOLDER) ? imagesIn(text) : undefined;
    // Transmit before drawing the cells, except when Pi clears the screen in the same write.
    if (!cleared && ids?.size) for (const o of this.#observers) o.drawing?.(ids);
    this.#original.call(this.#terminal, text);
    if (cleared) {
      for (const o of this.#observers) o.cleared();
      if (ids?.size) for (const o of this.#observers) o.drawing?.(ids);
    }
  }

  listen(observer: Observer) {
    this.#observers.add(observer);
    return {
      write: this.#original.bind(this.#terminal),
      otherPixels: () => {
        let used = 0;
        for (const other of this.#observers) if (other !== observer) used += other.pixels?.() ?? 0;
        return used;
      },
      dispose: () => {
        if (!this.#observers.delete(observer) || this.#observers.size) return;
        if (this.installed) this.#terminal.write = this.#original;
        if (frames.get(this.#terminal) === this) frames.delete(this.#terminal);
      },
    };
  }
}

export function observeFrames(terminal: TerminalWriter, observer: Observer) {
  let writer = frames.get(terminal);
  if (!writer?.installed) {
    writer = new FrameWriter(terminal);
    frames.set(terminal, writer);
  }
  return writer.listen(observer);
}
