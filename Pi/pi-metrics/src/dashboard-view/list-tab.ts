import { table, type Column, type Table } from "../kit/layout/columns.ts";
import { Line } from "../kit/layout/line.ts";
import { List } from "../kit/layout/list.ts";
import type { Look } from "../kit/layout/look.ts";
import type { Reading } from "../kit/layout/reader.ts";
import type { Action, Views } from "../kit/layout/view.ts";
import type { Preview } from "./contract.ts";
import type { Glance } from "./history.ts";

/** The rows a list keeps before its key figures get any. */
const LIST = 9;
const LEFT = "  ";

export const indented = (rows: readonly string[]): Line[] => rows.map((row) => new Line(row && LEFT + row));

type Figures = (width: number, look: Look) => readonly string[];

/** A list below the key figures, which give way on a low screen: the Overview has them too. */
export function belowFigures(
  figures: Figures,
  list: { draw(width: number, rows: number, look: Look): readonly Line[] },
  width: number,
  rows: number,
  look: Look,
): Line[] {
  const above = figures(width - LEFT.length - 1, look);
  const top = rows - above.length - 1 >= LIST ? [...indented(above), new Line()] : [];
  return [...top, ...list.draw(width, rows - top.length, look)];
}

type Options<T> = ConstructorParameters<typeof List<T>>[1];

/** A list that goes on where the items that are here end: `turn` tells whether a key led to another page. */
export class PagedList<T> extends List<T> {
  readonly #turn: (key: string) => boolean;

  constructor(views: Views, options: Options<T>, turn: (key: string) => boolean) {
    super(views, options);
    this.#turn = turn;
  }

  override press(key: string, text = ""): boolean {
    return this.#turn(key) || super.press(key, text);
  }

  override scroll(rows: number): void {
    if (!this.#turn(rows < 0 ? "up" : "down")) super.scroll(rows);
  }
}

/** What belongs to the selected item of a list, as its reader shows it. */
export function previewOf<T>(
  list: List<T>,
  glance: Glance,
  id: (item: T) => string,
  read: (item: T) => Reading,
): Preview | undefined {
  const item = list.selected;
  if (item === undefined) return undefined;
  const key = id(item);
  return { view: glance.of(key, () => read(list.selected ?? item)), open: () => list.open(key) };
}

/** Text, or what draws itself in rows of a width. */
export type Block = Exclude<Reading["body"], string>[number];

/** A table for a reader, which draws the rows on the screen alone. Its columns are measured once for each width. */
export function tableBlocks<T>(columns: readonly Column<T>[], items: readonly T[], isDense = false): Block[] {
  let known: { width: number; plan: Table<T> } | undefined;
  const planned = (width: number, look: Look): Table<T> => {
    if (known?.width !== width) known = { width, plan: table(columns, items, width, look, isDense) };
    return known.plan;
  };
  return [
    (width, look) => [planned(width, look).head].filter(Boolean),
    ...items.map(
      (item): Block =>
        (width, look) =>
          planned(width, look).rows(item),
    ),
  ];
}

export const FOLD = { open: "▾ ", closed: "▸ ", none: "  " } as const;

/** Whether a key opens or closes a row with others below it; undefined when it does neither. */
export function folds(key: string, isOpen: boolean): boolean | undefined {
  if (key === "space") return !isOpen;
  if (key === "right" && !isOpen) return true;
  return key === "left" && isOpen ? false : undefined;
}

export const foldAction = (isOpen: boolean, run: () => void): Action => ({
  key: "space",
  label: isOpen ? "fold" : "unfold",
  rank: 1,
  run,
});
