import { imageName } from "../pictures/references.ts";
import type { Block } from "./block.ts";
import { breaks, roomFor, type RowStart } from "./breaks.ts";
import type { Construct, Span, Style } from "./inline.ts";
import { between, visible, widthOf, type Piece, type Ruler } from "./pieces.ts";

/** Where a row lies in its block. It never depends on the cursor, so nothing moves up or down when marks show. */
export interface Row extends RowStart {
  readonly line: number;
  readonly to: number;
  /** What is drawn on the row while the cursor is elsewhere. */
  readonly picture?: string;
  /** Under the text of its line, with a picture or room for one: the cursor passes over it. */
  readonly under?: boolean;
}

export interface Drawing {
  readonly lines: string[];
  /** Something in it is still on its way. */
  readonly provisional: boolean;
}

export interface Canvas extends Ruler {
  highlight(code: string, language: string): readonly string[];
  /** Plain text of a row with colors. */
  plain(text: string): string;
  /** A formula or diagram, given as Markdown. */
  picture(source: string, width: number): Drawing;
  image(path: string, width: number): Drawing;
}

type Line = Block["lines"][number];
const spaces = (count: number): string => " ".repeat(Math.max(0, count));
const text = (at: number, shown: string, styles: readonly Style[] = []): Piece => ({
  from: at,
  to: at,
  text: shown,
  styles,
  whole: true,
});

/** The rows of one block at one width. */
export class BlockRows {
  readonly block: Block;
  readonly rows: readonly Row[];
  readonly width: number;
  /** The pictures it shows, each once. */
  readonly drawings = new Set<Drawing>();
  readonly #canvas: Canvas;
  readonly #code: readonly string[];
  /** What stands before the content of each line: the bars of its quotes, and room for the markers of its items. */
  readonly #leads: readonly (readonly Piece[])[];
  readonly #columns: readonly number[];
  readonly #lines: readonly (readonly Piece[])[];

  constructor(block: Block, width: number, canvas: Canvas) {
    this.block = block;
    this.width = width;
    this.#canvas = canvas;
    this.#code = block.code && !block.picture ? canvas.highlight(block.code.text, block.code.language) : [];
    this.#leads = block.lines.map((line) => this.#leadsOf(line));
    const pieces = block.lines.map((_, index) => this.#pieces(index));
    this.#columns = block.kind === "table" ? this.#table(pieces) : [];
    this.#lines = pieces.map((line, index) => this.#aligned(index, line));
    this.rows = this.#layout();
  }

  get provisional(): boolean {
    return [...this.drawings].some(({ provisional }) => provisional);
  }

  /** What a row shows while the cursor is at `col` of it and `open` is the construct it is in. */
  show(row: Row, open?: Construct, col = 0): Piece[] {
    const { from, line, picture, to, under } = row;
    const { content = 0 } = this.block.lines[line] ?? {};
    const drawn = picture !== undefined && (!open || !this.block.picture);
    if (under || (drawn && from >= content))
      return [...this.#hang(line, from), ...(drawn ? [{ ...text(from, picture), to }] : [])];
    const all = open ? this.#aligned(line, this.#pieces(line, open)) : (this.#lines[line] ?? []);
    const pieces = between(this.#canvas, all, from, to);
    if (drawn)
      return [
        ...pieces.filter((piece) => piece.to <= content),
        { from: content, to, text: picture, styles: [], whole: true },
      ];
    return visible(this.#canvas, [...(from ? this.#hang(line, from) : []), ...pieces], this.width, col);
  }

  #layout(): Row[] {
    const { block } = this;
    const rows = block.lines.flatMap((source, line): Row[] => {
      const pieces = this.#lines[line] ?? [];
      const starts = breaks(this.#canvas, pieces, this.width, widthOf(this.#canvas, this.#hang(line)));
      const own = starts.map(({ from, label }, index) => ({
        line,
        from,
        label,
        to: starts[index + 1]?.from ?? source.text.length,
      }));
      return [...own, ...this.#images(source, line)];
    });
    if (!block.picture) return rows;
    const drawing = this.#canvas.picture(block.picture, this.#room(0));
    this.drawings.add(drawing);
    const { lines: drawn } = drawing;
    if (!drawn.length) return rows;
    const above = Math.max(0, Math.floor((rows.length - drawn.length) / 2));
    const last = block.lines.length - 1;
    return Array.from({ length: Math.max(rows.length, drawn.length) }, (_, index) => ({
      ...(rows[index] ?? { line: last, from: Infinity, to: Infinity, under: true }),
      picture: drawn[index - above] ?? "",
    }));
  }

  /** The pictures of a line stand under it, whether the cursor is there or not. */
  #images({ spans }: Line, line: number): Row[] {
    return spans.flatMap(({ shown }) =>
      typeof shown === "object" && "images" in shown
        ? shown.images.flatMap((path) => {
            const drawing = this.#canvas.image(path, this.#room(line));
            this.drawings.add(drawing);
            return drawing.lines.map((picture) => ({ line, from: Infinity, to: Infinity, picture, under: true }));
          })
        : [],
    );
  }

  #leadsOf({ content, leads, spans, text: source }: Line): Piece[] {
    const quotes = new Set(leads.filter(({ kind }) => kind === "quote").map(({ from }) => from));
    return spans
      .filter(({ to }) => to <= content)
      .map(({ from, shown, styles, to }) => {
        const glyph = typeof shown === "string" ? shown : source.slice(from, to);
        return quotes.has(from) ? text(0, glyph, styles) : text(0, spaces(this.#canvas.measure(glyph)));
      });
  }

  /** The columns that a line has for its content. */
  #room(line: number): number {
    return Math.max(1, this.width - widthOf(this.#canvas, this.#leads[line] ?? []));
  }

  /** What later rows of a line begin with, unless that leaves too little for the text. */
  #hang(line: number, at = 0): Piece[] {
    const leads = this.#leads[line] ?? [];
    return widthOf(this.#canvas, leads) > this.width / 2 ? [] : leads.map((piece) => ({ ...piece, from: at, to: at }));
  }

  #pieces(index: number, open?: Construct): Piece[] {
    const line = this.block.lines[index];
    return line ? line.spans.map((span) => this.#piece(line, index, span, open)) : [];
  }

  #piece(line: Line, index: number, span: Span, open?: Construct): Piece {
    const { from, shown, styles, to } = span;
    const source = line.text.slice(from, to);
    const own = { from, to, text: source, styles };
    if (shown === undefined) {
      const drawn = styles.includes("codeBlock") ? this.#code[index - 1] : undefined;
      return drawn !== undefined && this.#canvas.plain(drawn) === source ? { ...own, drawn } : own;
    }
    if (span.of && span.of === open) return { ...own, styles: ["mark"] };
    const mark = span.of && { of: span.of, width: this.#canvas.measure(source), closes: span.closes ?? false };
    const as = (glyph: string, look = styles): Piece => ({ from, to, text: glyph, styles: look, whole: true, mark });
    if (typeof shown === "string") return as(shown);
    if ("bar" in shown) return shown.bar < 0 ? { ...own, mark } : as("│");
    if ("rule" in shown) {
      const room = this.#room(index);
      const label = shown.rule && `── ${shown.rule} `;
      return as(this.#canvas.slice(label.padEnd(room, "─"), 0, room), ["codeBlockBorder"]);
    }
    if ("images" in shown)
      return as(
        this.#canvas.slice(shown.images.map((path) => `[Image · ${imageName(path)}]`).join(" "), 0, this.width),
      );
    const drawing = this.#canvas.picture(shown.formula, this.width);
    this.drawings.add(drawing);
    const [row] = drawing.lines;
    return drawing.lines.length === 1 && row !== undefined ? as(row, []) : own;
  }

  /** The width of each column of a table, with room for the marks in its cells; none when it is too wide to line up. */
  #table(lines: readonly (readonly Piece[])[]): number[] {
    const widths: number[] = [];
    this.block.lines.forEach((line, index) => {
      if (index === 1) return;
      cellsOf(line, lines[index] ?? []).forEach((cell, column) => {
        const width = widthOf(this.#canvas, cell) + roomFor(this.#canvas, cell);
        widths[column] = Math.max(widths[column] ?? 0, width);
      });
    });
    const all = widths.reduce((sum, width) => sum + width + 1, 1) + (this.block.lines[0]?.content ?? 0);
    return all <= this.width ? widths : [];
  }

  /** Beside its bars a row is padded with what its cells leave of their columns, which stands for none of its text. */
  #aligned(index: number, pieces: Piece[]): Piece[] {
    const line = this.block.lines[index];
    if (!line || !this.#columns.length) return pieces;
    const rule = pieces.findIndex((_, at) => barOf(line.spans[at]) === -1);
    if (rule >= 0 && pieces[rule]?.styles[0] !== "mark") {
      const source = line.text.slice(line.content).trim();
      const middle = this.#columns.map((width) => "─".repeat(width)).join("┼");
      const glyph = (source.startsWith("|") ? "├" : "") + middle + (source.endsWith("|") ? "┤" : "");
      return pieces.with(rule, { ...pieces[rule]!, text: glyph, whole: true });
    }
    const cells = cellsOf(line, pieces);
    const left = (column: number): number => {
      const spare = (this.#columns[column] ?? 0) - widthOf(this.#canvas, cells[column] ?? []);
      const side = this.block.columns[column];
      if (!cells[column]?.length || spare <= 0 || !side || side === "left") return 0;
      return side === "right" ? spare : Math.floor(spare / 2);
    };
    return pieces.flatMap((piece, at) => {
      const column = barOf(line.spans[at]);
      if (column === undefined || column < 0) return [piece];
      const before = cells[column - 1];
      const spare = before ? (this.#columns[column - 1] ?? 0) - widthOf(this.#canvas, before) - left(column - 1) : 0;
      return [text(piece.from, spaces(spare)), piece, text(piece.to, spaces(left(column)))];
    });
  }
}

const barOf = (span: Span | undefined): number | undefined =>
  typeof span?.shown === "object" && "bar" in span.shown ? span.shown.bar : undefined;

/** The pieces of each cell; the first bar of a row that has one opens it. */
function cellsOf(line: Line, pieces: readonly Piece[]): Piece[][] {
  const cells: Piece[][] = [];
  let column = 0;
  pieces.forEach((piece, at) => {
    const bar = barOf(line.spans[at]);
    if (bar !== undefined) column = bar;
    else if (piece.from >= line.content) (cells[column] ??= []).push(piece);
  });
  return cells;
}
