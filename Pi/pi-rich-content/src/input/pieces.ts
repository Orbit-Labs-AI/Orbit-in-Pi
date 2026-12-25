import type { Construct, Style } from "./inline.ts";

/** What a part of a row shows, and the columns of the line it stands for. */
export interface Piece {
  readonly from: number;
  readonly to: number;
  readonly text: string;
  readonly styles: readonly Style[];
  /** The text with colors of its own, such as those of code. */
  readonly drawn?: string;
  /** It stands for its columns as one, instead of character by character. */
  readonly whole?: boolean;
  /** Set for a mark: the construct it belongs to, and the columns it takes when it shows. */
  readonly mark?: { readonly of: Construct; readonly width: number; readonly closes: boolean };
}

/** Measures and cuts text. Every width is in terminal columns. */
export interface Ruler {
  measure(text: string): number;
  /** The columns of a text from one on, with the colors it has there. */
  slice(text: string, from: number, columns: number): string;
  /** The characters of a text as the cursor steps over them. */
  segment(text: string): Iterable<{ readonly segment: string; readonly index: number }>;
}

export const widthOf = (ruler: Ruler, pieces: readonly Piece[]): number =>
  pieces.reduce((sum, { text }) => sum + ruler.measure(text), 0);

/** Where in a text the character begins that covers a column, or with `whole` the first one right of its left edge. */
function indexAt(ruler: Ruler, text: string, column: number, whole = false): number {
  let used = 0;
  for (const { index, segment } of ruler.segment(text)) {
    const width = ruler.measure(segment);
    if (whole ? used >= column : column < used + width) return index;
    used += width;
  }
  return text.length;
}

export function cut(ruler: Ruler, piece: Piece, start: number, end: number): Piece {
  if (start <= 0 && end >= piece.text.length) return piece;
  const text = piece.text.slice(start, end);
  const before = piece.text.slice(0, start);
  return {
    ...piece,
    from: piece.from + start,
    to: piece.from + end,
    text,
    ...(piece.drawn === undefined
      ? {}
      : { drawn: ruler.slice(piece.drawn, ruler.measure(before), ruler.measure(text)) }),
  };
}

/** The pieces of a line that lie on one of its rows. */
export function between(ruler: Ruler, pieces: readonly Piece[], from: number, to: number): Piece[] {
  return pieces.flatMap((piece) => {
    if (piece.whole) return piece.from >= from && piece.from < to ? [piece] : [];
    if (piece.to <= from || piece.from >= to) return [];
    return [cut(ruler, piece, Math.max(0, from - piece.from), Math.min(piece.to, to) - piece.from)];
  });
}

/** The column on the screen where a place in the text shows. */
export function columnOf(ruler: Ruler, pieces: readonly Piece[], col: number): number {
  let column = 0;
  for (const { from, text, to, whole } of pieces) {
    if (to <= col) column += ruler.measure(text);
    else if (from >= col || whole) break;
    else return column + ruler.measure(text.slice(0, col - from));
  }
  return column;
}

/** The place in the text that a column on the screen shows. */
export function placeAt(ruler: Ruler, pieces: readonly Piece[], column: number): number | undefined {
  let used = 0;
  for (const { from, text, whole } of pieces) {
    const width = ruler.measure(text);
    if (column < used + width) return whole ? from : from + indexAt(ruler, text, column - used);
    used += width;
  }
  return pieces.at(-1)?.to;
}

/** The columns of the character under the cursor; at the end of a text the cursor takes one. */
function widthUnder(ruler: Ruler, pieces: readonly Piece[], cursor: number): number {
  const piece = pieces.find(({ from, to, whole }) => !whole && from <= cursor && cursor < to);
  const [character] = piece ? ruler.segment(piece.text.slice(cursor - piece.from)) : [];
  return character ? ruler.measure(character.segment) : 1;
}

/**
 * The part of a row around the cursor when its marks make it too wide: it goes on beyond the edge instead of below.
 * It moves by half a row at a time, so the text stands still under most steps of the cursor.
 */
export function visible(ruler: Ruler, pieces: readonly Piece[], width: number, cursor: number): Piece[] {
  const all = widthOf(ruler, pieces);
  if (all <= width || width < 4) return [...pieces];
  // The character under the cursor has to be there in full, and may be wide.
  const right = columnOf(ruler, pieces, cursor) + widthUnder(ruler, pieces, cursor);
  const step = Math.max(1, Math.floor(width / 2) - 1);
  const start = right < width ? 0 : Math.min(all - width, Math.ceil((right - width + 1) / step) * step);
  const [first, end] = [start && start + 1, start + width < all ? start + width - 1 : all];
  const shown: Piece[] = [];
  let used = 0;
  for (const piece of pieces) {
    const left = used;
    used += ruler.measure(piece.text);
    if (used <= first || left >= end) continue;
    if (left >= first && used <= end) shown.push(piece);
    else if (!piece.whole) {
      const from = left < first ? indexAt(ruler, piece.text, first - left, true) : 0;
      shown.push(cut(ruler, piece, from, used > end ? indexAt(ruler, piece.text, end - left) : piece.text.length));
    }
  }
  const more = (from: number, to: number): Piece => ({ from, to, text: "…", styles: ["mark"], whole: true });
  if (start) shown.unshift(more(pieces[0]?.from ?? 0, shown[0]?.from ?? 0));
  if (end < all) shown.push(more(shown.at(-1)?.to ?? 0, pieces.at(-1)?.to ?? 0));
  return shown;
}
