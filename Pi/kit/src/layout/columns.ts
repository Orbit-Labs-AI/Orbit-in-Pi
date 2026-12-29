import { plainLine } from "../text.ts";
import { cellWidth, excerpt, pad, shorten, wrapLine, wrapText } from "./cells.ts";
import type { Look } from "./look.ts";

const GAP = 2;
/** With less room than this beside its name, a value stands below it. */
const BESIDE = 20;

export interface Column<T> {
  /** What stands above it, or before its value where every value has a row of its own. May be empty for a sign. */
  readonly head: string;
  /** Plain text; what is unsafe for a terminal in it is taken out here. */
  cell(item: T, width: number): string;
  paint?(text: string, item: T): string;
  readonly align?: "right";
  /** For text, which may be narrower than it is long, down to so many cells. Without it a value is never touched: a number. */
  readonly min?: number;
  /** The rows a text may take beside the other columns before it is shortened; 1 without it. */
  readonly lines?: number;
  /** For what is drawn to a width, such as a bar: it takes what the others leave, up to so many cells. */
  readonly fill?: number;
  /** For what the detail says too: it goes where texts would have less than twice their `min`, the highest rank first. */
  readonly rank?: number;
}

export interface Table<T> {
  readonly head: string;
  rows(item: T): readonly string[];
  /** Whether these rows hold all there is to read. */
  whole(item: T): boolean;
}

interface Sized<T> {
  readonly column: Column<T>;
  readonly natural: number;
  readonly least: number;
}

interface Placed<T> {
  readonly column: Column<T>;
  readonly width: number;
  readonly lines: number;
}

const isText = <T>({ min, fill }: Column<T>): boolean => min !== undefined && fill === undefined;

function valueOf<T>(column: Column<T>, item: T, width: number): string {
  return plainLine(column.cell(item, width));
}

function sized<T>(column: Column<T>, items: readonly T[], width: number): Sized<T> {
  const { fill, min } = column;
  const head = plainLine(column.head);
  const widthOf = (item: T): number => {
    const value = valueOf(column, item, width);
    return isText(column) ? Math.min(width, cellWidth(value.slice(0, width * 2))) : cellWidth(value);
  };
  let natural = fill ?? cellWidth(head);
  for (const item of fill === undefined ? items : []) {
    if (isText(column) && natural >= width) break;
    natural = Math.max(natural, widthOf(item));
  }
  return { column, natural, least: Math.min(natural, min ?? natural) };
}

const leastOf = <T>({ column, natural, least }: Sized<T>): number => (isText(column) ? natural : least);

function placed<T>(columns: readonly Sized<T>[], room: number, lines: number): Placed<T>[] | undefined {
  // What can be left out must not squeeze what cannot.
  const ease = columns.some(({ column }) => column.rank) ? 2 : 1;
  const floors = columns.map(({ column, natural, least }) =>
    isText(column) ? Math.min(natural, least * ease) : least,
  );
  const widths = columns.map(({ natural }) => natural);
  let over = widths.reduce((sum, width) => sum + width, GAP * (columns.length - 1)) - room;
  const narrow = (which: (column: Column<T>) => boolean): void => {
    while (over > 0) {
      const spare = columns.map(({ column }, at) => (which(column) && widths[at]! > floors[at]! ? widths[at]! : 0));
      const widest = Math.max(...spare);
      if (!widest) return;
      widths[spare.indexOf(widest)]! -= 1;
      over -= 1;
    }
  };
  narrow(({ fill }) => fill !== undefined);
  narrow(() => true);
  if (over > 0) return undefined;
  return columns.map(({ column }, at) => ({ column, width: widths[at]!, lines: column.lines ?? lines }));
}

/** All columns, then one less at a time, until only those without a rank are left. */
function* givingWay<T>(columns: readonly Sized<T>[]): Generator<readonly Sized<T>[]> {
  let left = columns;
  for (;;) {
    yield left;
    const highest = Math.max(0, ...left.map(({ column }) => column.rank ?? 0));
    const next = left.findLast(({ column }) => highest > 0 && column.rank === highest);
    if (!next) return;
    left = left.filter((column) => column !== next);
  }
}

function fitting<T>(columns: readonly Sized<T>[], room: number, lines: number): Placed<T>[] | undefined {
  for (const kept of givingWay(columns)) {
    const fit = placed(kept, room, lines);
    if (fit) return fit;
  }
  return undefined;
}

function linesOf<T>({ column, width, lines: most }: Placed<T>, item: T): string[] {
  const value = valueOf(column, item, width);
  if (!isText(column)) return [value];
  const text = excerpt(value, most * width);
  if (most === 1) return [shorten(text, width)];
  const rows = wrapLine(text, width);
  return rows.length <= most ? rows : [...rows.slice(0, most - 1), shorten(rows.slice(most - 1).join(" "), width)];
}

function rowsOf<T>(columns: readonly Placed<T>[], item: T, look: Look): string[] {
  const values = columns.map((column) => linesOf(column, item));
  const height = Math.max(1, ...values.map(({ length }) => length));
  return Array.from({ length: height }, (_, row) =>
    columns
      .map(({ column, width }, at) => {
        const text = values[at]?.[row] ?? "";
        const blank = " ".repeat(Math.max(0, width - cellWidth(text)));
        const shown = text && (column.paint?.(text, item) ?? look.fg("text", text));
        return column.align === "right" ? blank + shown : shown + blank;
      })
      .join(" ".repeat(GAP))
      .trimEnd(),
  );
}

function headOf<T>(columns: readonly Placed<T>[], look: Look): string {
  if (!columns.some(({ column }) => column.head)) return "";
  const heads = columns.map(({ column, width }) => pad(shorten(plainLine(column.head), width), width, column.align));
  return look.fg("muted", heads.join(" ".repeat(GAP)).trimEnd());
}

const isRead = <T>(column: Placed<T>, item: T): boolean =>
  !isText(column.column) ||
  linesOf(column, item).join("").replaceAll(" ", "") === valueOf(column.column, item, column.width).replaceAll(" ", "");

/**
 * One plan for all items. Side by side while the texts have their room; then the first text has rows of its own and the
 * values stand below it, still in columns; then every value has its own row. With `dense`, for a long list on a low
 * screen, texts are shortened down to their `min` before anything moves below them; otherwise none is.
 */
export function table<T>(
  columns: readonly Column<T>[],
  items: readonly T[],
  width: number,
  look: Look,
  dense = false,
): Table<T> {
  const lines = dense ? 1 : Infinity;
  const all = columns.map((column) => sized(column, items, width));
  const whole = (shown: readonly Placed<T>[]) => (item: T) =>
    columns.every((column) => {
      const at = shown.find((one) => one.column === column);
      return at ? isRead(at, item) : column.fill !== undefined || !valueOf(column, item, width);
    });
  const roomy = dense ? all : all.map((one) => (one.column.lines ? one : { ...one, least: leastOf(one) }));
  const beside = fitting(roomy, width, lines);
  if (beside) return { head: headOf(beside, look), rows: (item) => rowsOf(beside, item, look), whole: whole(beside) };

  const lead = all.slice(
    0,
    Math.max(
      0,
      all.findIndex(({ column }) => isText(column)),
    ) + 1,
  );
  const name = lead.at(-1)!;
  const signs = lead.slice(0, -1).reduce((sum, { natural }) => sum + natural + GAP, 0);
  const first = [
    ...lead.slice(0, -1).map(({ column, natural }) => ({ column, width: natural, lines })),
    { column: name.column, width: Math.max(1, Math.min(name.natural, width - signs)), lines },
  ];
  const others = all.slice(lead.length);
  const indent = " ".repeat(signs);
  const below = fitting(others, width - signs, lines);
  if (below)
    return {
      head: indent + headOf(below, look),
      rows: (item) => [...rowsOf(first, item, look), ...rowsOf(below, item, look).map((row) => indent + row)],
      whole: whole([...first, ...below]),
    };

  const kept = others.filter(({ column }) => !column.rank && column.fill === undefined).map(({ column }) => column);
  return {
    head: "",
    rows: (item) => [
      ...rowsOf(first, item, look),
      ...record(kept, item, width - signs, look).map((row) => indent + row),
    ],
    whole: whole([...first, ...kept.map((column) => ({ column, width, lines }))]),
  };
}

type Field = readonly [name: string, value: string, paint?: (text: string) => string];

/** Values with their names, each in full in as many rows as it takes. */
export function fields(all: readonly Field[], width: number, look: Look): string[] {
  const names = Math.max(0, ...all.map(([name]) => cellWidth(plainLine(name))));
  const beside = width - names - GAP >= BESIDE;
  const indent = " ".repeat(beside ? names + GAP : GAP);
  return all.flatMap(([name, value, paint = (text: string) => look.fg("text", text)]) => {
    const rows = wrapText(value, width - indent.length).map((row) => (row ? paint(row) : ""));
    if (!beside)
      return [...wrapText(name, width).map((row) => look.fg("muted", row)), ...rows.map((row) => indent + row)];
    return rows.map((row, index) => (index ? indent : `${look.fg("muted", pad(plainLine(name), names))}  `) + row);
  });
}

/** All that the columns say about an item, also what a narrow list leaves out. */
export function record<T>(columns: readonly Column<T>[], item: T, width: number, look: Look): string[] {
  const said = columns.flatMap((column): Field[] => {
    const value = column.head && column.fill === undefined ? column.cell(item, width) : "";
    return value ? [[column.head, value, (text) => column.paint?.(text, item) ?? look.fg("text", text)]] : [];
  });
  return fields(said, width, look);
}
