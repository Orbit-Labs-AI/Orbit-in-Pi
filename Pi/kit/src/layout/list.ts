import { plainLine } from "../text.ts";
import { clip, pad, wrapText } from "./cells.ts";
import { record, table, type Column, type Table } from "./columns.ts";
import { Line } from "./line.ts";
import type { Look } from "./look.ts";
import { Reader, type Reading } from "./reader.ts";
import { paging, type Action, type View, type Views } from "./view.ts";
import { windowOf } from "./window.ts";

const MARKER = "›";
const RIGHT = 1;
/** So many items to pick from have a digit each, which picks them too. */
const DIGITS = 9;
/** Of a longer list, so many items around the selected one decide how wide the columns are. */
const SAMPLE = 400;
/** From here on there is room for the names of the columns, and for a note. */
const HEADED = 8;
const NOTED = 14;
const NOTE_ROWS = 4;

interface ListOptions<T> {
  readonly title: string;
  /** Asked at every drawing. The selection follows the item with its ID, wherever it moves. */
  items(): readonly T[];
  id(item: T): string;
  readonly columns: readonly Column<T>[];
  readonly empty: string;
  /** Text above the items, such as the question they answer. What does not fit is a click or `?` away. */
  readonly intro?: string;
  /** About the selected item, below the list where there is room. */
  note?(item: T): string | undefined;
  /** What the reader shows of an item; without it, all that the columns say. */
  detail?(item: T): Reading;
  /** Picks an item by Enter, a tap or the digit before it. What the screen doesn't show whole is opened first. */
  readonly choose?: { readonly label: string; run(item: T): void };
  readonly leave?: string;
  /** For the selected item, or for the list. */
  actions?(item: T | undefined): readonly Action[];
  /** Typing searches in all columns; a letter that is the key of an action does that instead, and `/` always searches. */
  readonly find?: boolean;
}

/** A list from which every item opens in the reader, and to which one comes back at the same place. */
export class List<T> implements View {
  readonly #views: Views;
  readonly #options: ListOptions<T>;
  #id: string | undefined;
  #index = 0;
  #first = 0;
  #page = 1;
  #count = 0;
  #query: string | undefined;
  #reading: string | undefined;
  #whole = new Map<string, readonly string[]>();
  #numbers: readonly string[] = [];
  #overflows = true;
  #introCut = false;

  constructor(views: Views, options: ListOptions<T>) {
    this.#views = views;
    this.#options = options;
  }

  get title(): string {
    return this.#options.title;
  }

  get place(): string {
    return this.#count ? `${this.#index + 1}/${this.#count}` : "";
  }

  get leave(): string | undefined {
    return this.#options.leave;
  }

  get typing(): boolean {
    return this.#query !== undefined;
  }

  get selected(): T | undefined {
    return this.#locate(this.#items());
  }

  get reading(): string | undefined {
    return this.#reading;
  }

  get actions(): readonly Action[] {
    const { choose, actions, find } = this.#options;
    const item = this.selected;
    const verb = choose && item !== undefined && this.#isWhole(item) ? choose.label : "open";
    return [
      ...(item === undefined ? [] : [{ key: "enter", label: verb, run: () => this.#enter(item) }]),
      ...(actions?.(item) ?? []),
      ...(find && !this.typing ? [{ key: "/", label: "search", rank: 5, run: () => void (this.#query = "") }] : []),
      ...(this.#overflows ? paging(this) : []),
    ];
  }

  select(id: string): T | undefined {
    const items = this.#items();
    const index = items.findIndex((item) => this.#options.id(item) === id);
    return index < 0 ? undefined : this.#select(items, index);
  }

  /** Selects an item and shows it in the reader, in place of what is open there. */
  open(id: string): void {
    const item = this.select(id);
    if (item !== undefined) this.#show(item);
  }

  press(key: string, text = ""): boolean {
    if (this.#search(key, text)) return true;
    const { find } = this.#options;
    const vi: Readonly<Record<string, string>> = find ? {} : { k: "up", j: "down", g: "home", G: "end" };
    const steps: Readonly<Record<string, number>> = {
      up: -1,
      down: 1,
      pageUp: -this.#page,
      pageDown: this.#page,
      home: -Infinity,
      end: Infinity,
    };
    const step = steps[vi[key] ?? key];
    if (step !== undefined) {
      this.#move(this.#items(), step);
      return true;
    }
    if (key === "right") {
      const item = this.selected;
      if (item !== undefined) this.#show(item);
      return true;
    }
    const numbered = this.#numbers[Number(key) - 1];
    if (numbered !== undefined) {
      this.#tap(numbered);
      return true;
    }
    if (key === "?" && this.#introCut) {
      this.#showIntro();
      return true;
    }
    return false;
  }

  scroll(rows: number): void {
    this.#move(this.#items(), Math.sign(rows));
  }

  draw(width: number, rows: number, look: Look): Line[] {
    const { columns, id, empty, note } = this.#options;
    const items = this.#items();
    const selected = this.#locate(items);
    const at = this.#index;
    const digits = this.#isNumbered(items);
    this.#numbers = digits ? items.map(id) : [];
    const left = MARKER.length + (digits ? 2 : 1);
    const inner = Math.max(1, width - left - RIGHT);
    const above = [...this.#intro(width, rows, look), ...this.#searchRow(look)];
    this.#whole.clear();
    this.#overflows = false;
    if (selected === undefined) {
      const said = this.#query ? `Nothing matches ${this.#query}.` : empty;
      return [...above, ...wrapText(said, inner).map((row) => new Line(`  ${look.fg("muted", row)}`))].slice(0, rows);
    }
    const notes = rows >= NOTED ? this.#note(note?.(selected), inner, look) : [];
    const height = rows - above.length - notes.length;
    const from = Math.max(0, Math.min(at - SAMPLE / 2, items.length - SAMPLE));
    const planned = (dense: boolean) => table(columns, items.slice(from, from + SAMPLE), inner, look, dense);
    const plan = (items.length < height && this.#fits(items, planned(false), height)) || planned(true);
    if (plan.head && height >= HEADED) above.push(new Line(" ".repeat(left) + plan.head));
    const room = Math.max(1, rows - above.length - notes.length);

    const drawn = new Map<number, readonly string[]>();
    const rowsAt = (index: number): readonly string[] => {
      const known = drawn.get(index) ?? plan.rows(items[index]!);
      drawn.set(index, known);
      return known;
    };
    const { first, end } = windowOf({
      count: items.length,
      selected: at,
      room,
      first: this.#first,
      height: (index) => rowsAt(index).length,
    });
    this.#first = first;
    this.#page = Math.max(1, end - first);
    this.#overflows = end - first < items.length;

    const shown = items.slice(first, end);
    const isTall = shown.some((_, offset) => rowsAt(first + offset).length > 1);
    const lines = shown.flatMap((item, offset) => {
      const index = first + offset;
      const key = id(item);
      const own = rowsAt(index);
      const clipped = own.map((row) => clip(row, inner));
      if (this.#options.choose && own.length <= room && clipped.every((row, i) => row === own[i]) && plan.whole(item))
        this.#whole.set(key, this.#values(item));
      return clipped.map((row, nth) => {
        const isSelected = index === at;
        const digit = digits ? String(index + 1) : "";
        const sign = isSelected ? MARKER : isTall && !digits ? "·" : " ";
        const marker = nth ? " ".repeat(left) : look.fg(isSelected || digits ? "accent" : "dim", `${sign}${digit} `);
        const text = marker + row;
        return new Line(isSelected ? look.bg("selectedBg", pad(text, width)) : text, () => this.#tap(key));
      });
    });
    return [...above, ...lines.slice(0, room), ...notes];
  }

  /** The plan that shortens nothing, as long as it shows every item at once. */
  #fits(items: readonly T[], plan: Table<T>, height: number): Table<T> | undefined {
    let left = plan.head ? height - 1 : height;
    for (const item of items) left -= plan.rows(item).length;
    return left < 0 ? undefined : plan;
  }

  #values(item: T): string[] {
    return this.#options.columns.map((column) => (column.fill === undefined ? column.cell(item, 0) : ""));
  }

  #items(): readonly T[] {
    const { items } = this.#options;
    const words = (this.#query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    const all = items();
    const found = words.length
      ? all.filter((item) => {
          const text = this.#values(item).join(" ").toLowerCase();
          return words.every((word) => text.includes(word));
        })
      : all;
    this.#count = found.length;
    return found;
  }

  /** The selected item among these. When it is gone, the one that took its place. */
  #locate(items: readonly T[]): T | undefined {
    const { id } = this.#options;
    const here = items[this.#index];
    if (here !== undefined && id(here) === this.#id) return here;
    const moved = this.#id === undefined ? -1 : items.findIndex((item) => id(item) === this.#id);
    const index = moved >= 0 ? moved : Math.max(0, Math.min(this.#index, items.length - 1));
    // What came in above pushes the window along, so that the selected row stays where it was.
    if (moved >= 0) this.#first = Math.max(0, this.#first + index - this.#index);
    return this.#select(items, index);
  }

  #select(items: readonly T[], index: number): T | undefined {
    const item = items[index];
    this.#index = Math.max(0, index);
    if (item !== undefined) this.#id = this.#options.id(item);
    return item;
  }

  #move(items: readonly T[], step: number): void {
    this.#locate(items);
    this.#select(items, Math.max(0, Math.min(this.#index + step, items.length - 1)));
  }

  #isNumbered(items: readonly T[]): boolean {
    const { choose, find } = this.#options;
    return choose !== undefined && !find && items.length <= DIGITS;
  }

  #isWhole(item: T): boolean {
    const shown = this.#whole.get(this.#options.id(item));
    return shown !== undefined && this.#values(item).every((value, at) => value === shown[at]);
  }

  #tap(id: string): void {
    const item = this.select(id);
    if (item !== undefined) this.#enter(item);
  }

  #enter(item: T): void {
    const { choose } = this.#options;
    if (choose && this.#isWhole(item)) choose.run(item);
    else this.#show(item);
  }

  #show(item: T): void {
    const { id, title, detail, choose, actions, columns, note } = this.#options;
    const key = id(item);
    // The reader says the name of an item in full by itself, in its title or below it.
    const name = columns.find(({ min, fill }) => min !== undefined && fill === undefined) ?? columns[0];
    const others = columns.filter((column) => column !== name);
    const read = (): Reading => {
      const now = this.#options.items().find((one) => id(one) === key) ?? item;
      const own = detail?.(now) ?? {
        title: name ? plainLine(name.cell(now, 0)) : title,
        body: [
          (width: number, look: Look) => record(others, now, width, look),
          ...["", note?.(now) ?? ""].slice(note ? 0 : 2),
        ],
      };
      const pick: Action[] = choose
        ? [{ key: "enter", label: choose.label, afterReading: true, run: () => (this.#views.back(), choose.run(now)) }]
        : [];
      return { ...own, actions: [...pick, ...(own.actions ?? actions?.(now) ?? [])] };
    };
    this.#views.open(new Reader(read, () => (this.#reading = undefined)), this);
    this.#reading = key;
  }

  #search(key: string, text: string): boolean {
    if (!this.#options.find) return false;
    const query = this.#query;
    if (query === undefined) {
      if (!text.trim()) return false;
      return this.#seek(text === "/" ? "" : text);
    }
    if (key === "escape") this.#query = undefined;
    else if (key === "backspace") return this.#seek(query ? [...query].slice(0, -1).join("") : undefined);
    else if (text) return this.#seek(query + text);
    else return false;
    return true;
  }

  /** Selects the first match. When the search ends, the item that was found stays selected. */
  #seek(query: string | undefined): true {
    this.#query = query;
    this.#id = undefined;
    this.#index = 0;
    return true;
  }

  #searchRow(look: Look): Line[] {
    if (this.#query === undefined) return [];
    return [
      new Line(
        `  ${look.fg("accent", "/")} ${look.fg("text", plainLine(this.#query))}${look.cursor ?? ""}${look.fg("accent", "▏")}`,
      ),
    ];
  }

  #intro(width: number, rows: number, look: Look): Line[] {
    const { intro } = this.#options;
    this.#introCut = false;
    if (!intro) return [];
    const all = wrapText(intro, Math.max(1, width - 2 - RIGHT));
    const most = Math.max(1, rows >> 1);
    this.#introCut = all.length > most;
    const shown = (this.#introCut ? all.slice(0, most - 1) : all).map((row) => new Line(`  ${look.fg("text", row)}`));
    if (this.#introCut)
      shown.push(
        new Line(`  ${look.fg("accent", "?")} ${look.fg("muted", "read all of it")}`, () => this.#showIntro()),
      );
    return rows >= HEADED ? [...shown, new Line()] : shown;
  }

  #showIntro(): void {
    const { intro = "", title } = this.#options;
    this.#views.open(new Reader(() => ({ title, body: intro })), this);
  }

  #note(text: string | undefined, width: number, look: Look): Line[] {
    if (!text) return [];
    const rows = wrapText(text, width);
    const shown =
      rows.length > NOTE_ROWS ? [...rows.slice(0, NOTE_ROWS - 1), `${clip(rows[NOTE_ROWS - 1]!, width - 1)}…`] : rows;
    return [new Line(), ...shown.map((row) => new Line(`  ${look.fg("muted", row)}`))];
  }
}
