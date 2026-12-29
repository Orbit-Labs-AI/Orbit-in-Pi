import { sliceByColumn, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import type { CellPlace } from "../host/selected-rows.ts";
import { rolesOf, textColumns } from "../markdown/selection.ts";
import { PICTURE_CELLS, placements, PLACEHOLDER } from "../terminal/kitty-wire.ts";

/** A letter of a text: in which block, and behind how many others of it. */
export type Spot = readonly [block: number, offset: number];

/** What stands in some columns of a row. Further rows of a picture have no letter of their own. */
export interface DrawnLetters {
  readonly row: number;
  readonly from: number;
  readonly to: number;
  readonly letters: string;
}

/** A cell of a table with the first and the last of the lines its row takes, and the letters it has. */
interface Cell {
  readonly first: number;
  readonly last: number;
  readonly start: Spot;
  end: Spot;
}
interface Piece extends DrawnLetters {
  readonly drawn: string;
  readonly spot: Spot;
  readonly length: number;
  readonly cell: Cell | undefined;
}

const PICTURES = new RegExp(`(${PICTURE_CELLS.source})`, "u");
/** The cells of a picture's first row are marked with this. */
const FIRST_ROW = `${PLACEHOLDER}\u0305`;
const PICTURE = "\ufffc";
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const known = new WeakMap<readonly string[], DrawnText>();

/** Without blanks, which depend on the width. A picture is one letter, however many cells and rows it takes. */
const lettersIn = (drawn: string): string =>
  drawn.replace(PICTURE_CELLS, (cells) => (cells.startsWith(FIRST_ROW) ? PICTURE : "")).replace(/\s+/g, "");

const charactersOf = (drawn: string): string[] =>
  drawn
    .split(PICTURES)
    .flatMap((part) =>
      part.startsWith(PLACEHOLDER) ? [part] : Array.from(graphemes.segment(part), ({ segment }) => segment),
    );

/** How many letters of a piece stand before a column. What this cuts through is behind a start and before an end. */
function lettersTo({ drawn, from, length, to }: Piece, column: number, end: boolean): number {
  if (column <= from) return 0;
  if (column >= to) return length;
  let [at, count] = [from, 0];
  for (const character of charactersOf(drawn)) {
    const next = at + visibleWidth(character);
    if (end ? at >= column : next > column) break;
    count += lettersIn(character).length;
    at = next;
  }
  return count;
}

/** The column at which a letter of a piece begins, or the one behind the letter before it. */
function columnOf({ drawn, from, length, to }: Piece, count: number, end: boolean): number {
  if (count === (end ? length : 0)) return end ? to : from;
  let [column, before] = [from, 0];
  for (const character of charactersOf(drawn)) {
    const letters = lettersIn(character).length;
    if (before === count && (end || letters)) break;
    before += letters;
    column += visibleWidth(character);
  }
  return column;
}

const inOrder = (one: Spot, other: Spot): number => one[0] - other[0] || one[1] - other[1];

/** What a text of the chat says and where, in the order one reads it: a cell of a table before the next, however many lines it takes. */
export class DrawnText {
  readonly #pieces: Piece[] = [];
  readonly #rows: readonly string[];
  /** The letter each picture is. */
  readonly #pictures = new Map<number, Spot>();
  #block = -1;
  #offset = 0;

  private constructor(rows: readonly string[]) {
    this.#rows = rows;
    const roles = rolesOf(rows);
    const tableIn = (row: number) => roles[row]?.find((role) => role.kind === "table");
    let open = false;
    for (let row = 0; row < rows.length; row++) {
      const begins = !open;
      const line = stripTerminalSequences(rows[row]!);
      open = line.trim() !== "";
      if (!open) continue;
      if (begins) [this.#block, this.#offset] = [this.#block + 1, 0];
      const table = tableIn(row);
      if (!table) for (const columns of textColumns(roles[row] ?? [], visibleWidth(line))) this.#add(row, columns);
      else {
        const first = row;
        while (tableIn(row + 1)?.continued) row++;
        const lines = Array.from({ length: row - first + 1 }, (_, line) => tableIn(first + line)!);
        // A record has the titles beside its values. They come first, as in the row above all others.
        const add = (titles: boolean) => {
          const columns = table.cells.map(() => [] as [line: number, from: number, to: number][]);
          for (const [i, one] of lines.entries()) {
            const part = titles ? one.titles : one;
            if (!part) continue;
            for (const [j, [from, to]] of part.columns.entries()) {
              if (to > from) columns[(one.firstColumn ?? 0) + j]!.push([first + i, one.column + from, one.column + to]);
            }
          }
          for (const column of columns) {
            const cell = { first, last: row, start: this.#spot, end: this.#spot };
            for (const [line, from, to] of column) this.#add(line, [from, to], cell);
            cell.end = this.#spot;
          }
        };
        if (table.titles) add(true);
        add(false);
      }
    }
  }

  /** Pi keeps the rows of a text until it draws others. */
  static of(rows: readonly string[]): DrawnText {
    const text = known.get(rows) ?? new DrawnText(rows);
    known.set(rows, text);
    return text;
  }

  get #spot(): Spot {
    return [this.#block, this.#offset];
  }

  #add(row: number, [from, to]: readonly [number, number], cell?: Cell): void {
    const part = stripTerminalSequences(sliceByColumn(this.#rows[row]!, from, to - from, true));
    const drawn = part.trim();
    if (!drawn) return;
    const start = from + visibleWidth(part) - visibleWidth(part.trimStart());
    const letters = lettersIn(drawn);
    const spot = this.#spot;
    const piece = {
      row,
      from: start,
      to: start + visibleWidth(drawn),
      drawn,
      letters,
      spot,
      length: letters.length,
      cell,
    };
    if (letters) this.#pieces.push(piece);
    this.#offset += letters.length;
    if (drawn.includes(PLACEHOLDER)) this.#addPictures(piece);
  }

  /** Each row of a picture stands for the same letter. */
  #addPictures(piece: Piece): void {
    const line = this.#rows[piece.row]!;
    for (const { at, cells, id, row } of placements(line)) {
      const from = visibleWidth(stripTerminalSequences(line.slice(0, at)));
      if (from < piece.from || from >= piece.to) continue;
      const first = this.#pictures.get(id);
      if (!row) this.#pictures.set(id, [piece.spot[0], piece.spot[1] + lettersTo(piece, from, false)]);
      else if (first)
        this.#pieces.push({ ...piece, from, to: from + visibleWidth(cells), letters: "", spot: first, length: 1 });
    }
  }

  /** From which letter to which one a text is selected. Of cells with several lines Copy gives all when more than one is. */
  selected(from: CellPlace, to: CellPlace): readonly [start: Spot, end: Spot] | undefined {
    /** The first line of a row of a table that is selected. */
    const touched = new Map<number, number>();
    const parts = this.#pieces.flatMap((piece) => {
      const { cell, row, spot } = piece;
      if (row < from.row || row > to.row) return [];
      const start = row === from.row ? lettersTo(piece, from.column, false) : 0;
      const end = row === to.row ? lettersTo(piece, to.column, true) : piece.length;
      if (end <= start) return [];
      if (cell) touched.set(cell.first, Math.min(row, touched.get(cell.first) ?? row));
      return [{ cell, start: [spot[0], spot[1] + start] as const, end: [spot[0], spot[1] + end] as const }];
    });
    const whole = parts.map((part) => {
      const { cell } = part;
      return cell && touched.get(cell.first)! < Math.min(to.row, cell.last) ? cell : part;
    });
    const [start] = whole.map((part) => part.start).sort(inOrder);
    const end = whole
      .map((part) => part.end)
      .sort(inOrder)
      .at(-1);
    return start && end && [start, end];
  }

  /** Where the letters from one to another are drawn; without an end, from the first or to the last one. */
  drawn(start: Spot = [0, 0], end: Spot = [Number.POSITIVE_INFINITY, 0]): DrawnLetters[] {
    return this.#pieces.flatMap((piece) => {
      const [block, offset] = piece.spot;
      const within = (at: number): number => Math.max(0, Math.min(piece.length, at - offset));
      if (block < start[0] || block > end[0]) return [];
      const first = block === start[0] ? within(start[1]) : 0;
      const last = block === end[0] ? within(end[1]) : piece.length;
      if (last <= first) return [];
      const [from, to] = [columnOf(piece, first, false), columnOf(piece, last, true)];
      return [{ row: piece.row, from, to, letters: piece.letters.slice(first, last) }];
    });
  }
}
