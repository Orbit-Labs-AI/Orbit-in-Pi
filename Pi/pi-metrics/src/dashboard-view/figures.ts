import { cellWidth, pad, wrapText } from "../kit/layout/cells.ts";
import type { Look } from "../kit/layout/look.ts";
import type { Color, Mark } from "./colors.ts";
import { hBar } from "./meters.ts";

/**
 * The one grid of all figures: names, numbers that end below each other, and what is to be said about them. It is the
 * same in every group, so the numbers of a whole tab stand in one column.
 */
const INDENT = 2;
const VALUE = 11;
const GAP = 3;
/** With less room than this beside a number, what is said about it stands below. */
const BESIDE = 18;
/** From here on the key figures stand side by side. */
const ROW_OF_TILES = 66;
/** The narrowest group that still has room beside its numbers, and the most of them side by side. */
const GROUP = 56;
const ABREAST = 3;
const GUTTER = 4;

type Said = string | Mark;
export type Remark = Said | false | 0 | null | undefined;

const blanks = (count: number): string => " ".repeat(Math.max(0, count));
const namesOf = (width: number): number => (width < GROUP ? 14 : 17);
const isSaid = (remark: Remark): remark is Said => Boolean(remark);

/** Remarks one after the other in as many rows as they need. */
export function flow(remarks: readonly Remark[], width: number, look: Look): string[] {
  const rows: string[] = [];
  let used = 0;
  for (const remark of remarks.filter(isSaid)) {
    const [color, text] = typeof remark === "string" ? (["muted", remark] as const) : remark;
    const parts = wrapText(text, width).map((row) => look.fg(color, row));
    const size = cellWidth(parts.at(-1) ?? "");
    if (used && parts.length === 1 && used + 3 + size <= width) {
      rows.push(`${rows.pop() ?? ""}${look.fg("muted", " · ")}${parts[0]}`);
      used += 3 + size;
    } else {
      rows.push(...parts);
      used = size;
    }
  }
  return rows;
}

export interface Fact {
  readonly name: string;
  /** Without a number, what is said takes its place. */
  readonly value?: string | undefined;
  readonly color?: Color | undefined;
  readonly remarks?: readonly Remark[] | undefined;
  /** Its part of the whole, from 0 to 1. */
  readonly bar?: number | undefined;
}

function factRows(
  label: string,
  fact: Omit<Fact, "name">,
  width: number,
  look: Look,
  indent: number,
  isTerse = false,
): string[] {
  const { value, color = "text", remarks = [], bar } = fact;
  const names = INDENT + namesOf(width);
  const end = value === undefined ? names : names + VALUE;
  const left = value === undefined ? label : label + blanks(end - cellWidth(label) - cellWidth(value) - 1);
  const start = value === undefined ? left : `${left} ${look.fg(color, value)}`;
  if (value !== undefined && cellWidth(start) > width) {
    const below = blanks(indent + INDENT);
    return [
      label,
      ...wrapText(value, width - below.length).map((row) => below + look.fg(color, row)),
      ...flow(remarks, width - below.length, look).map((row) => below + row),
    ];
  }
  const next = Math.max(end, cellWidth(start)) + (value === undefined ? 0 : GAP);
  const room = width - next;
  if (bar !== undefined) return [room < 8 ? start : pad(start, next) + hBar(bar, Math.min(room, 32), look)];
  const terse = isTerse && room < BESIDE;
  const said = room > 0 ? flow(terse ? remarks.slice(0, 1) : remarks, room, look) : [];
  if (terse && said.length !== 1) return [start];
  if (room >= BESIDE || said.length === 1) {
    const [first = "", ...others] = said;
    return [first ? pad(start, next) + first : start, ...others.map((row) => blanks(next) + row)];
  }
  const below = blanks(indent + INDENT);
  return [start, ...flow(remarks, width - below.length, look).map((row) => below + row)];
}

/** Facts under a heading, which can have a number of its own. Without any it says nothing. */
export function group(
  title: string,
  facts: readonly (Fact | false | undefined)[],
  width: number,
  look: Look,
  head: Omit<Fact, "name"> = {},
): string[] {
  const said = facts.filter((fact) => fact !== undefined && fact !== false);
  if (!said.length) return [];
  return [
    ...factRows(look.fg("text", look.bold(title)), head, width, look, 0),
    ...said.flatMap((fact) => factRows(blanks(INDENT) + look.fg("muted", fact.name), fact, width, look, INDENT)),
  ];
}

export interface Tile {
  readonly name: string;
  readonly value: string;
  readonly color?: Color | undefined;
  readonly remarks?: readonly Remark[];
}

/**
 * The figures one looks for first: side by side, or as rows of the grid on a narrow screen. With `isTerse`, what is to
 * be said about them is left out where it would need rows of its own.
 */
export function tiles(
  all: readonly (Tile | false | undefined)[],
  width: number,
  look: Look,
  isTerse = false,
): string[] {
  const shown = all.filter((tile) => tile !== undefined && tile !== false);
  if (width < ROW_OF_TILES) {
    return shown.flatMap(({ name, ...fact }) => factRows(look.fg("muted", name), fact, width, look, 0, isTerse));
  }
  const each = Math.min(40, Math.floor((width + GUTTER) / 4));
  const columns = shown.map(({ name, value, color = "text", remarks = [] }) => [
    look.fg("muted", name),
    look.fg(color, look.bold(value)),
    ...flow(remarks, each - 2, look),
  ]);
  return beside(columns, each);
}

function beside(columns: readonly (readonly string[])[], each: number): string[] {
  const height = Math.max(0, ...columns.map(({ length }) => length));
  return Array.from({ length: height }, (_, row) =>
    columns
      .map((rows) => pad(rows[row] ?? "", each))
      .join("")
      .trimEnd(),
  );
}

type Group = (width: number) => readonly string[];

/** Groups below each other, or side by side with their headings in one row. Those that say nothing take no place. */
export function sheet(groups: readonly Group[], width: number): string[] {
  const abreast = Math.max(1, Math.min(ABREAST, Math.floor((width + GUTTER) / (GROUP + GUTTER))));
  const each = Math.min(GROUP + 24, Math.floor((width + GUTTER) / abreast));
  const said = groups.map((draw) => draw(abreast === 1 ? width : each - GUTTER)).filter(({ length }) => length);
  const bands = Array.from({ length: Math.ceil(said.length / abreast) }, (_, band) =>
    said.slice(band * abreast, (band + 1) * abreast),
  );
  return bands.flatMap((band, nth) => [...(nth ? [""] : []), ...(abreast === 1 ? band.flat() : beside(band, each))]);
}
