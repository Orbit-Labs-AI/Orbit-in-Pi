import { plainLine, plainText } from "../text.ts";
import { cellWidth, characterAt, wrapLine } from "./cells.ts";
import { Line } from "./line.ts";
import type { Look } from "./look.ts";
import { paging, TITLE_FRAME, type Action, type View } from "./view.ts";

type Row = string | Line;
/** Plain text, or what draws itself in rows of a width. What a row does when it is clicked needs a key too. */
type Block = string | ((width: number, look: Look) => readonly Row[]);

export interface Reading {
  readonly title: string;
  /** Text somebody else chose may be given as it is. Of blocks, only those on the screen are drawn. */
  readonly body: string | readonly Block[];
  /** Stays above the text where the screen is high enough for both; otherwise the text begins with it. */
  readonly head?: readonly Block[];
  readonly actions?: readonly Action[];
  readonly leave?: string;
  /** A text that grows at its end: that stays in view as long as the user is there. */
  readonly live?: boolean;
}

const LEFT = 2;
const RIGHT = 1;
/** From here on a blank row sets the head apart. */
const AIRY = 12;
/** A longer line is cut into parts, so that one of a megabyte isn't wrapped whole for every frame. */
const LONGEST = 4000;

const innerOf = (width: number): number => Math.max(1, width - LEFT - RIGHT);

function* linesOf(text: string): Generator<string> {
  for (const line of plainText(text).replaceAll("\t", "   ").split("\n")) {
    let rest = line;
    while (rest.length > LONGEST) {
      const at = characterAt(rest, LONGEST);
      yield rest.slice(0, at);
      rest = rest.slice(at);
    }
    yield rest;
  }
}

function blocksOf(body: Reading["body"]): readonly Block[] {
  const all = typeof body === "string" ? [body] : body;
  return all.flatMap((block): Block[] => (typeof block === "string" ? [...linesOf(block)] : [block]));
}

/** Any text in full: it wraps, scrolls by key, wheel and touch, and keeps its place when the screen turns. */
export class Reader implements View {
  readonly #read: () => Reading;
  #reading: Reading;
  #blocks: readonly Block[];
  /** The block and the row of it that are at the top. */
  #block = 0;
  #row = 0;
  #width = 0;
  #page = 1;
  #move = 0;
  #end = false;
  #atEnd = false;
  #seen = false;
  #share = 0;
  /** The blocks that stand before those of the body. */
  #front = 0;
  #overflows = true;
  readonly #closed: (() => void) | undefined;

  /** `read` is asked at every drawing, so what it says is always current. */
  constructor(read: () => Reading, closed?: () => void) {
    this.#read = read;
    this.#closed = closed;
    this.#reading = read();
    this.#blocks = blocksOf(this.#reading.body);
    this.#end = this.#reading.live ?? false;
  }

  get title(): string {
    return plainLine(this.#reading.title);
  }

  get place(): string {
    const place = `${Math.round(this.#share * 100)}%`;
    // The title is worth more than the place in the text.
    const hasRoom = cellWidth(this.title) + place.length + 3 <= this.#width - TITLE_FRAME;
    return this.#overflows && hasRoom ? place : "";
  }

  get leave(): string | undefined {
    return this.#reading.leave;
  }

  get unread(): boolean {
    return !this.#seen;
  }

  get actions(): readonly Action[] {
    const { actions = [] } = this.#reading;
    // An answer that waits for the end of the text can have the key that leads there.
    if (this.unread && actions.some(({ afterReading }) => afterReading))
      return [
        { key: "enter", label: "read on", run: () => void this.press("enter") },
        ...actions.filter(({ key }) => key !== "enter"),
      ];
    return [...actions, ...(this.#overflows ? paging(this) : [])];
  }

  dispose(): void {
    this.#closed?.();
  }

  press(key: string): boolean {
    // If there is nothing to scroll, let the arrows select the answer as in Pi's confirmation dialog.
    if (!this.#overflows && (key === "down" || key === "up") && this.#reading.actions?.some((a) => a.afterReading))
      return false;
    const page = Math.max(1, this.#page - 1);
    const steps: Readonly<Record<string, number>> = {
      up: -1,
      k: -1,
      down: 1,
      j: 1,
      pageUp: -page,
      b: -page,
      pageDown: page,
      space: page,
      enter: page,
      home: -Infinity,
      g: -Infinity,
      end: Infinity,
      G: Infinity,
    };
    const step = steps[key];
    if (step === undefined) return false;
    this.scroll(step);
    return true;
  }

  scroll(rows: number): void {
    if (rows === Infinity) this.#end = true;
    else this.#move += rows;
  }

  draw(width: number, rows: number, look: Look): Line[] {
    const inner = innerOf(width);
    const isSame = this.#refresh();
    // Who has read to the end keeps the end in view when the text gets more or less room.
    if (isSame && this.#atEnd && !this.#move && this.#block + this.#row > 0) this.#end = true;
    const rowsOf = (block: Block): readonly Row[] =>
      typeof block === "string" ? wrapLine(block, inner).map((row) => look.fg("text", row)) : block(inner, look);
    const { title } = this;
    const head = blocksOf(this.#reading.head ?? []);
    const pinned = head.flatMap(rowsOf);
    const isPinned = pinned.length > 0 && pinned.length < rows / 3;
    const named: Block[] = [(cells) => wrapLine(title, cells).map((row) => look.bold(row)), ""];
    const front = [
      ...(cellWidth(title) > width - TITLE_FRAME ? named : []),
      ...(isPinned || !head.length ? [] : [...head, ""]),
    ];
    const blocks = [...front, ...this.#blocks];
    // The place in the text stays the same when something comes before it, unless its beginning is on show.
    if (this.#block + this.#row > 0 && this.#block >= this.#front) this.#block += front.length - this.#front;
    this.#front = front.length;

    const drawn = new Map<number, readonly Row[]>();
    const rowsAt = (at: number): readonly Row[] => {
      const known = drawn.get(at) ?? rowsOf(blocks[at] ?? "");
      drawn.set(at, known);
      return known;
    };
    const above = isPinned ? [...pinned, ...(rows < AIRY ? [] : [""])] : [];
    const room = rows - above.length;
    this.#settle(blocks.length, rowsAt, width, room);
    let shown = this.#collect(blocks.length, rowsAt, room);
    if (shown.length < room) {
      this.#back(room - shown.length, rowsAt);
      shown = this.#collect(blocks.length, rowsAt, room);
    }
    this.#overflows = !this.#atEnd || this.#block > 0 || this.#row > 0;
    this.#end = this.#atEnd && this.#reading.live === true;
    this.#seen ||= this.#atEnd;
    this.#page = room;
    return [...above, ...shown].map((row) => {
      if (typeof row === "string") return new Line(row && " ".repeat(LEFT) + row);
      return row.moved(LEFT);
    });
  }

  /** Tells whether the text is still the same. */
  #refresh(): boolean {
    const { body } = this.#reading;
    this.#reading = this.#read();
    if (this.#reading.body === body) return true;
    this.#blocks = blocksOf(this.#reading.body);
    if (!this.#reading.live) this.#seen = false;
    return false;
  }

  #settle(count: number, rowsAt: (at: number) => readonly Row[], width: number, rows: number): void {
    if (this.#width) this.#row = Math.floor((this.#row * innerOf(this.#width)) / innerOf(width));
    this.#width = width;
    const last = Math.max(0, count - 1);
    if (this.#end || this.#block > last) {
      this.#block = last;
      this.#row = rowsAt(last).length;
      this.#back(rows, rowsAt);
    }
    this.#row = Math.max(0, Math.min(this.#row, rowsAt(this.#block).length - 1));
    if (this.#move < 0) this.#back(-this.#move, rowsAt);
    for (let left = this.#move; left > 0;) {
      const rest = rowsAt(this.#block).length - this.#row;
      if (left < rest || this.#block === last) {
        this.#row = Math.max(0, Math.min(this.#row + left, rowsAt(this.#block).length - 1));
        break;
      }
      left -= rest;
      this.#block += 1;
      this.#row = 0;
    }
    this.#move = 0;
  }

  #back(rows: number, rowsAt: (at: number) => readonly Row[]): void {
    let left = rows;
    while (left > 0 && (this.#row > 0 || this.#block > 0)) {
      if (this.#row === 0) {
        this.#block -= 1;
        this.#row = rowsAt(this.#block).length;
      }
      const step = Math.min(this.#row, left);
      this.#row -= step;
      left -= step;
    }
  }

  #collect(count: number, rowsAt: (at: number) => readonly Row[], rows: number): Row[] {
    const shown: Row[] = [];
    let row = this.#row;
    this.#atEnd = false;
    for (let at = this.#block; at < count; at++) {
      const lines = rowsAt(at);
      const part = lines.slice(row, row + rows - shown.length);
      shown.push(...part);
      if (part.length) this.#share = (at + (row + part.length) / lines.length) / count;
      if (row + part.length < lines.length) return shown;
      row = 0;
    }
    this.#atEnd = true;
    this.#share = 1;
    return shown;
  }
}
