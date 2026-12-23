import { cellWidth, padCells } from "./cells.ts";
import { hBar } from "./meters.ts";
import type { Palette } from "./palette.ts";

/**
 * The one grid of all tabs. A group has its heading at the left edge and its content two columns in. Names, numbers and
 * remarks have a column each, at the same place in every group; a wide dashboard has two such sheets side by side.
 */
export const INDENT = 2;
export const VALUE = 11;
/** Between a number and what is said or drawn beside it. */
export const GAP = 3;
const GUTTER = 4;
/** From here on there is room for two sheets. */
const WIDE = 118;
/** From here on the key figures stand side by side. */
const ROW_OF_TILES = 68;
/** Further right the eye loses the row it came from. */
export const WIDEST = 156;

export type Remark = string | false | 0 | null | undefined;

const nameWidth = (cols: number): number => (cols < 56 ? 14 : 17);
const spaces = (count: number): string => " ".repeat(Math.max(0, count));
const tinted = (p: Palette, text: string): string => (text.includes("\x1b") ? text : p.muted(text));

/** The width of a group: half of a wide dashboard, all of a narrower one. */
export const groupWidth = (cols: number): number => (cols >= WIDE ? Math.floor((cols - GUTTER) / 2) : cols);

/** Remarks in as many rows as they need. Only one that is wider than a row is cut. */
export function flow(remarks: readonly Remark[], width: number, p: Palette): string[] {
  const rows: string[] = [];
  let row = "";
  for (const remark of remarks) {
    if (!remark) continue;
    const text = tinted(p, remark);
    const longer = row && row + p.muted(" · ") + text;
    if (longer && cellWidth(longer) <= width) row = longer;
    else {
      if (row) rows.push(row);
      row = padCells(text, Math.min(cellWidth(text), Math.max(1, width)));
    }
  }
  return row ? [...rows, row] : rows;
}

export interface Fact {
  readonly name: string;
  /** A number, which ends where the others end. Without one, the remarks take its place. */
  readonly value?: string | undefined;
  readonly remarks?: readonly Remark[] | undefined;
  /** Its part of the whole, from 0 to 1. */
  readonly bar?: number | undefined;
  readonly tone?: "accent" | "warn" | undefined;
}

export interface Group {
  readonly title: string;
  readonly rows: readonly string[];
}

/** `name` with its number, and the rest beside it in as many rows as that needs. */
function sheetRow(
  name: string,
  { value, remarks = [], bar, tone }: Omit<Fact, "name">,
  cols: number,
  p: Palette,
  names = nameWidth(cols),
): string[] {
  const start = INDENT + names;
  const number = value === undefined ? "" : spaces(VALUE - cellWidth(value)) + p[tone ?? "fg"](value) + spaces(GAP);
  const left = name + spaces(Math.max(2, start - cellWidth(name))) + number;
  const width = cols - cellWidth(left);
  if (bar !== undefined) return [left + hBar(bar, width, p.fg2, p.faint)];
  const [first = "", ...others] = flow(remarks, width, p);
  return [left + first, ...others.map((row) => spaces(cellWidth(left)) + row)];
}

/** The title of a group, with a number and remarks of its own. */
export function heading(title: string, head: Omit<Fact, "name">, cols: number, p: Palette, names?: number): string[] {
  return sheetRow(p.fg(p.bold(title)), head, cols, p, names);
}

/**
 * Facts under a heading, which can have a number of its own. A group without facts says nothing. Below a table, `names`
 * is the width that puts the numbers into its column.
 */
export function group(
  title: string,
  facts: readonly (Fact | false | undefined)[],
  cols: number,
  p: Palette,
  head: Omit<Fact, "name"> = {},
  names?: number,
): Group {
  const said = facts.filter((fact) => fact !== undefined && fact !== false);
  if (!said.length) return { title, rows: [] };
  return {
    title,
    rows: [
      ...heading(title, head, cols, p, names),
      ...said.flatMap((fact) => sheetRow(spaces(INDENT) + p.muted(fact.name), fact, cols, p, names)),
    ],
  };
}

export interface Tile {
  readonly name: string;
  readonly value: string;
  readonly tone?: "accent" | "warn" | undefined;
  /** What the figure means, in words of different length: the first that fit are taken. */
  readonly remarks?: readonly Remark[];
}

/** The figures one looks for first: side by side, or as rows of the grid where the dashboard is narrow. */
export function tiles(all: readonly (Tile | false | undefined)[], cols: number, p: Palette): string[] {
  const shown = all.filter((tile) => tile !== undefined && tile !== false);
  if (cols < ROW_OF_TILES) {
    const longest = cols - INDENT - nameWidth(cols) - VALUE - GAP;
    return shown.flatMap(({ name, remarks, ...fact }) =>
      sheetRow(p.muted(name), { ...fact, remarks: [fitting(remarks, longest)] }, cols, p),
    );
  }
  const half = groupWidth(cols) === cols ? Math.floor((cols + 2) / 2) : groupWidth(cols) + GUTTER;
  const quarter = Math.floor(half / 2);
  const between = quarter < 20 ? 1 : 2;
  const row = (text: (tile: Tile, width: number) => string): string =>
    shown.reduce((line, tile, i) => {
      const start = Math.floor(i / 2) * half + (i % 2) * quarter;
      const width = Math.min(quarter - between, cols - start);
      return padCells(line, start) + padCells(text(tile, width), width);
    }, "");
  return [
    row(({ name }) => p.muted(name)),
    row(({ value, tone }) => p[tone ?? "fg"](p.bold(value))),
    row(({ remarks }, width) => tinted(p, fitting(remarks, width))),
  ];
}

function fitting(wordings: readonly Remark[] = [], width: number): string {
  const said = wordings.filter((text) => typeof text === "string" && text !== "") as string[];
  return said.find((text) => cellWidth(text) <= width) ?? said.at(-1) ?? "";
}

interface Band {
  readonly titles: readonly string[];
  readonly rows: readonly string[];
}

/** Groups in pairs with their headings in one row, or each by itself. */
function bandsOf(groups: readonly Group[], cols: number, abreast: 1 | 2): Band[] {
  const said = groups.filter(({ rows }) => rows.length);
  const width = groupWidth(cols);
  if (width === cols || abreast === 1) return said.map(({ title, rows }) => ({ titles: [title], rows }));
  return said.flatMap((left, i) => {
    if (i % 2) return [];
    const right = said[i + 1];
    const height = Math.max(left.rows.length, right?.rows.length ?? 0);
    const rows = Array.from({ length: height }, (_, row) =>
      right ? padCells(left.rows[row] ?? "", width + GUTTER) + (right.rows[row] ?? "") : (left.rows[row] ?? ""),
    );
    return [{ titles: [left.title, ...(right ? [right.title] : [])], rows }];
  });
}

/** Whole groups from `first` on, as many as fit, and how many bands those are. */
function stack(bands: readonly Band[], first: number, room: number): { rows: string[]; next: number } {
  const rows: string[] = [];
  let next = first;
  for (; next < bands.length; next++) {
    const band = bands[next]?.rows ?? [];
    // The names of the others need a row, and a blank one before it.
    const reserved = next + 1 < bands.length || first > 0 ? 2 : 0;
    if (rows.length && rows.length + 1 + band.length + reserved > room) break;
    if (rows.length) rows.push("");
    rows.push(...band);
  }
  return { rows, next };
}

/** Groups below each other or side by side. Where not all fit, the keys go through them, and the others are named. */
export class Groups {
  readonly #abreast: 1 | 2;
  #first = 0;

  /** `abreast` is 1 for groups as wide as the dashboard. */
  constructor(abreast: 1 | 2 = 2) {
    this.#abreast = abreast;
  }

  press(key: string): void {
    const steps: Record<string, number> = { up: -1, down: 1, pageUp: -3, pageDown: 3, home: -99, end: 99 };
    this.#first = Math.max(0, this.#first + (steps[key] ?? 0));
  }

  draw(groups: readonly Group[], cols: number, room: number, p: Palette): string[] {
    const bands = bandsOf(groups, cols, this.#abreast);
    let last = 0;
    while (last < bands.length - 1 && stack(bands, last, room).next < bands.length) last++;
    this.#first = Math.min(this.#first, last);
    const { rows, next } = stack(bands, this.#first, room);
    const named = (sign: string, part: readonly Band[]): string =>
      part.length ? `${sign} ${part.flatMap(({ titles }) => titles).join(", ")}` : "";
    const others = [named("↑", bands.slice(0, this.#first)), named("↓", bands.slice(next))].filter(Boolean).join("   ");
    if (others && rows.length + 2 <= room) rows.push("", p.muted(others));
    return rows.length > room ? [...rows.slice(0, Math.max(0, room - 1)), p.muted(spaces(INDENT) + "…")] : rows;
  }
}
