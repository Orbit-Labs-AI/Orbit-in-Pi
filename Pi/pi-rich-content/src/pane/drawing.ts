import type { TuiMouseEvent } from "@earendil-works/pi-tui";
import { drawnInDock } from "../terminal/kitty-frames.ts";
import type { DrawingScreen, Frame } from "../viewer/display.ts";
import type { Dimensions, Output, Screen } from "./protocol.ts";

type Tell = (message: Output) => void;
type Listener = Parameters<DrawingScreen["addInputListener"]>[0];

class Writer {
  readonly #tell: Tell;
  columns: number;
  rows: number;
  readonly kittyProtocolActive: boolean;

  constructor(screen: Extract<Screen, { type: "dock" }>, tell: Tell) {
    this.columns = screen.columns;
    this.rows = screen.rows;
    this.kittyProtocolActive = screen.kitty;
    this.#tell = tell;
  }

  write(text: string): void {
    this.#tell({ type: "draw", text });
  }
}

/** The dock's end in the viewer. An animation changes a picture, usually none of its rows. */
export class Drawing implements DrawingScreen {
  readonly terminal: Writer;
  readonly #tell: Tell;
  readonly #listeners = new Set<Listener>();
  #frame: Frame | undefined;
  #last: readonly string[] = [];
  #escape = false;
  #next: NodeJS.Immediate | undefined;

  constructor(screen: Extract<Screen, { type: "dock" }>, tell: Tell) {
    this.#tell = tell;
    this.terminal = new Writer(screen, tell);
  }

  addInputListener(listener: Listener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  mount(frame: Frame): void {
    this.#frame = frame;
    this.requestRender();
  }

  resize({ columns, rows }: Dimensions): void {
    Object.assign(this.terminal, { columns, rows });
    this.requestRender();
  }

  input(data: string): void {
    for (const listener of this.#listeners) if (listener(data)?.consume) return;
    this.#frame?.handleInput?.(data);
    this.requestRender();
  }

  mouse(event: TuiMouseEvent): void {
    if (this.#frame?.handleMouse?.(event)?.render !== false) this.requestRender();
  }

  requestRender(): void {
    if (this.#frame) this.#next ??= setImmediate(() => this.draw());
  }

  draw(): void {
    clearImmediate(this.#next);
    this.#next = undefined;
    if (!this.#frame) return;
    const rows = this.#frame.render(this.terminal.columns);
    if (!rows.length) return;
    const changed: [number, string][] = [];
    rows.forEach((line, index) => {
      if (line !== this.#last[index]) changed.push([index, line]);
    });
    const holdsEscape = !!this.#frame.holdsEscape;
    if (!changed.length && rows.length === this.#last.length && holdsEscape === this.#escape) return;
    this.#last = rows;
    this.#escape = holdsEscape;
    drawnInDock(this.terminal, rows);
    this.#tell({ type: "rows", changed, length: rows.length, holdsEscape });
  }

  dispose(): void {
    clearImmediate(this.#next);
    this.#frame = undefined;
    this.#listeners.clear();
  }
}
