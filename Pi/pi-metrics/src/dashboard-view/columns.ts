import { padCells } from "./cells.ts";
import type { Palette } from "./palette.ts";
import { GAP, INDENT, VALUE, type Group } from "./sheet.ts";

interface Column<T> {
  readonly head: string | ((width: number) => string);
  /** With the space before it. Without a width it takes what the others leave: a bar. */
  readonly width?: number;
  /** Words begin at the same place, numbers end there. */
  readonly words?: true;
  /** The narrowest dashboard with room for it. */
  readonly from?: number;
  cell(item: T, width: number): string;
}

/** A group whose rows have more than one number. The names of the columns stand in the row of its heading. */
export class Table<T> {
  readonly #columns: readonly { readonly column: Column<T>; readonly width: number }[];
  readonly #name: number;
  readonly #p: Palette;

  /** `name` is the width of the first column at most; without a bar it takes what the others leave. */
  constructor(cols: number, p: Palette, name: number, columns: readonly Column<T>[]) {
    const shown = columns.filter(({ from = 0 }) => cols >= from);
    const left = cols - INDENT - shown.reduce((sum, { width = 0 }) => sum + width, 0);
    const bar = shown.some(({ width }) => width === undefined);
    this.#p = p;
    this.#name = Math.max(6, bar ? Math.min(name, Math.floor(left * 0.6)) : Math.min(name, left));
    this.#columns = shown.map((column) => ({ column, width: column.width ?? Math.max(GAP + 4, left - this.#name) }));
  }

  /** The width of the names in a group of facts whose numbers stand below those of the first column. */
  get names(): number {
    return this.#name + (this.#columns[0]?.width ?? 0) - VALUE;
  }

  head(title: string): string {
    const name = padCells(this.#p.fg(this.#p.bold(title)), INDENT + this.#name);
    return name + this.#cells(({ head }, width) => this.#p.muted(typeof head === "string" ? head : head(width)));
  }

  /** A row without its indent, which is where a list marks the selected one. */
  row(name: string, item: T): string {
    return padCells(name, this.#name) + this.#cells((column, width) => column.cell(item, width));
  }

  /** All rows, below a head of its own or one that is there already. */
  group(title: string, items: readonly T[], name: (item: T) => string, headed = true): Group {
    const rows = items.map((item) => " ".repeat(INDENT) + this.row(name(item), item));
    const head = headed ? this.head(title) : this.#p.fg(this.#p.bold(title));
    return { title, rows: rows.length ? [head, ...rows] : [] };
  }

  #cells(text: (column: Column<T>, width: number) => string): string {
    return this.#columns
      .map(({ column, width }) => {
        if (column.words || column.width === undefined)
          return " ".repeat(GAP) + padCells(text(column, width - GAP), width - GAP);
        // One blank at least, so that a long number never touches its neighbor.
        return " " + padCells(text(column, width - 1), width - 1, "right");
      })
      .join("");
  }
}
