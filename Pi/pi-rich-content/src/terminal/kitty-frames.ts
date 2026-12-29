import { imagesIn, LOSES_IMAGES, PLACEHOLDER } from "./kitty-wire.ts";

export type TerminalWriter = { write(text: string): void; drainInput?(maxMs?: number, idleMs?: number): Promise<void> };
interface Observer {
  cleared(): void;
  draining?(): number | undefined;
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
  #restoreDrain?: () => void;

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

  /** A docked viewer hears the host's clears and visible image IDs, not the bytes Pi writes around them. */
  shown(lines?: readonly string[]): void {
    if (!lines) {
      for (const observer of this.#observers) observer.cleared();
    } else if ([...this.#observers].some((observer) => observer.drawing)) {
      const ids = imagesIn(lines.join(""));
      for (const observer of this.#observers) observer.drawing?.(ids);
    }
  }

  /** Stop asking for receipts before Pi drains input. A file transfer may outlast Pi's usual 50 ms of silence. */
  #watchDrain(): void {
    const terminal = this.#terminal;
    const drain = terminal.drainInput;
    if (!drain || this.#restoreDrain) return;
    const watch = (max?: number, idle?: number) => {
      for (const observer of this.#observers) {
        const wait = observer.draining?.();
        if (wait) idle = Math.max(idle ?? 0, wait);
      }
      return drain.call(terminal, max, idle);
    };
    terminal.drainInput = watch;
    this.#restoreDrain = () => {
      if (terminal.drainInput === watch) terminal.drainInput = drain;
    };
  }

  listen(observer: Observer) {
    this.#observers.add(observer);
    if (observer.draining) this.#watchDrain();
    return {
      write: this.#original.bind(this.#terminal),
      otherPixels: () => {
        let used = 0;
        for (const other of this.#observers) if (other !== observer) used += other.pixels?.() ?? 0;
        return used;
      },
      dispose: () => {
        if (!this.#observers.delete(observer) || this.#observers.size) return;
        this.#restoreDrain?.();
        if (this.installed) this.#terminal.write = this.#original;
        if (frames.get(this.#terminal) === this) frames.delete(this.#terminal);
      },
    };
  }
}

export function drawnInDock(terminal: TerminalWriter, lines?: readonly string[]): void {
  frames.get(terminal)?.shown(lines);
}

export function observeFrames(terminal: TerminalWriter, observer: Observer) {
  let writer = frames.get(terminal);
  if (!writer?.installed) {
    writer = new FrameWriter(terminal);
    frames.set(terminal, writer);
  }
  return writer.listen(observer);
}
