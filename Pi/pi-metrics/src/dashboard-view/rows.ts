import { cellWidth } from "./cells.ts";
import type { Palette } from "./palette.ts";

export type Row = string | Line;
type Click = () => void;

export class Line {
  #text = "";
  #columns = 0;
  readonly #regions: { from: number; until: number; click: Click }[] = [];

  get text() {
    return this.#text;
  }
  get columns() {
    return this.#columns;
  }

  add(text: string, click?: Click): this {
    const from = this.#columns;
    this.#text += text;
    this.#columns += cellWidth(text);
    if (click) this.#regions.push({ from, until: this.#columns, click });
    return this;
  }

  /** Moves it to the right, with what can be clicked. */
  indent(by: number): this {
    this.#text = " ".repeat(by) + this.#text;
    this.#columns += by;
    for (const region of this.#regions) {
      region.from += by;
      region.until += by;
    }
    return this;
  }

  click(column: number) {
    this.#regions.find((part) => column >= part.from && column < part.until)?.click();
  }
}

interface Chip {
  readonly label: string;
  readonly on: boolean;
  click(): void;
}

/** What the user can switch between, as many as fit. */
export function chipBar(name: string, chips: readonly Chip[], cols: number, p: Palette): Line {
  const all = chips.reduce((sum, { label }) => sum + cellWidth(label) + 2, cellWidth(name) + 1);
  const bar = new Line().add(all <= cols ? p.muted(name) + " " : "");
  for (const { label, on, click } of chips) {
    if (bar.columns + cellWidth(label) + 2 > cols) break;
    bar.add(on ? p.active(` ${label} `) : p.muted(` ${label} `), click);
  }
  return bar;
}

export const fold = (hasChildren: boolean, folded: boolean): string => (hasChildren ? (folded ? "▸" : "▾") : " ");

export function windowStart(scroll: number, length: number, rows: number): number {
  return Math.min(Math.max(0, scroll), Math.max(0, length - rows));
}

export class Scroll {
  offset = 0;

  move(key: string, page: number) {
    if (key === "home") this.offset = 0;
    if (key === "up") this.offset = Math.max(0, this.offset - 1);
    if (key === "pageUp") this.offset = Math.max(0, this.offset - page);
    if (key === "down") this.offset++;
    if (key === "pageDown") this.offset += page;
  }

  window<T>(items: readonly T[], rows: number): T[] {
    const start = windowStart(this.offset, items.length, rows);
    return items.slice(start, start + rows);
  }
}

export interface Items<T> {
  readonly length: number;
  at(index: number): T | undefined;
}

export class Selection {
  index = 0;

  at(count: number) {
    return Math.max(0, Math.min(this.index, count - 1));
  }

  move(key: string, count: number, page = 0): boolean {
    const last = Math.max(0, count - 1);
    switch (key) {
      case "home":
        this.index = 0;
        break;
      case "end":
        this.index = last;
        break;
      case "up":
        this.index = Math.max(0, this.index - 1);
        break;
      case "down":
        this.index = Math.min(last, this.index + 1);
        break;
      case "pageUp":
        if (!page) return false;
        this.index = Math.max(0, this.index - page);
        break;
      case "pageDown":
        if (!page) return false;
        this.index = Math.min(last, this.index + page);
        break;
      default:
        return false;
    }
    return true;
  }

  /** The rows around the selected one, which has a sign and its own ground. What does not fit is counted. */
  draw<T>(
    p: Palette,
    items: Items<T>,
    room: number,
    render: (item: T) => string,
    click: (index: number, item: T) => void,
  ): Line[] {
    const selected = this.at(items.length);
    const all = items.length <= room;
    const rows = all ? items.length : Math.max(1, room - 1);
    const first = Math.max(0, selected + 1 - rows);
    const lines: Line[] = [];
    for (let i = first; i < Math.min(items.length, first + rows); i++) {
      const item = items.at(i);
      if (item === undefined) break;
      const text = render(item);
      lines.push(new Line().add(i === selected ? p.selected(`› ${text}`) : `  ${text}`, () => click(i, item)));
    }
    const below = items.length - first - rows;
    const others = [first && `${first} above`, below && `${below} below`].filter(Boolean).join(", ");
    if (!all && room > 1) lines.push(new Line().add(p.muted(`  … ${others}`)));
    return lines;
  }
}
