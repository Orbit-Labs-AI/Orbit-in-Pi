import { wrapTextWithAnsi, type Component, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import { clip, wrapText } from "../kit/layout/cells.ts";
import { errorMessage } from "../kit/text.ts";

/** A line, which wraps where it is too long, or what draws itself in rows of a width. */
export type Part = string | ((width: number) => readonly string[]);

const rowsOf = (part: Part, width: number): readonly string[] =>
  typeof part === "string" ? wrapTextWithAnsi(part, Math.max(1, width)) : part(Math.max(1, width));

export const indented =
  (part: Part, by = 2): Part =>
  (width) =>
    rowsOf(part, width - by).map((row) => row && " ".repeat(by) + row);

/** A part beside its sign of one cell, also where it wraps. */
export const marked =
  (sign: string, part: Part): Part =>
  (width) =>
    rowsOf(part, width - 2).map((row, index) => `${index ? " " : sign} ${row}`);

/** An error here would end Pi, which guards only the call of a renderer: it is shown in place of the rows. */
export function guarded(width: number, draw: () => string[]): string[] {
  try {
    return draw();
  } catch (error) {
    return wrapText(`AGY's part cannot be drawn: ${errorMessage(error)}`, width - 1).map((row) => ` ${row}`);
  }
}

/** Pi's own text begins one column in, and leaves one free at the end. A row that is too wide would end Pi. */
const drawn = (parts: readonly Part[], width: number): string[] =>
  parts.flatMap((part) => rowsOf(indented(part, 1), width - 1)).map((row) => clip(row, width));

/** Something in the chat that opens and closes by a click, and with all others by Pi's key for it. */
export class Card implements Component {
  readonly #parts: (isOpen: boolean) => readonly Part[];
  #isOpen: boolean;
  #rows: readonly string[] = [];
  #width = -1;

  constructor(parts: (isOpen: boolean) => readonly Part[], isOpen: boolean) {
    this.#parts = parts;
    this.#isOpen = isOpen;
  }

  render(width: number): readonly string[] {
    if (width !== this.#width) this.#rows = this.#draw(this.#isOpen, width);
    this.#width = width;
    return this.#rows;
  }

  invalidate(): void {
    this.#width = -1;
  }

  handleMouse({ type, button, width }: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (type !== "click" || button !== "left") return undefined;
    const rows = this.#draw(!this.#isOpen, width);
    // One that has no more to show leaves the click to Pi.
    if (rows.join("\n") === this.render(width).join("\n")) return undefined;
    this.#isOpen = !this.#isOpen;
    this.#rows = rows;
    return { handled: true };
  }

  #draw(isOpen: boolean, width: number): string[] {
    return guarded(width, () => drawn(this.#parts(isOpen), width));
  }
}
