import type { Block } from "./block.ts";
import { Document } from "./document.ts";
import type { Point } from "./inline.ts";
import { columnOf, placeAt, type Piece } from "./pieces.ts";
import { BlockRows, type Canvas, type Drawing, type Row } from "./rows.ts";

/** A row of the field, in the form in which Pi's editor keeps its own. */
interface PlacedRow {
  readonly logicalLine: number;
  readonly startCol: number;
  readonly length: number;
  readonly text: string;
  /** The first line of its block. */
  readonly first: number;
  readonly row: Row;
  readonly of: BlockRows;
}

export interface FieldLayout {
  readonly width: number;
  readonly lines: readonly string[];
  readonly rows: readonly PlacedRow[];
  /** The first row of each line. */
  readonly firstRows: readonly number[];
}

/** What makes rows go stale besides the text: a new `epoch` all of them, a new `round` those that wait for a picture. */
interface Stamp {
  readonly epoch: string;
  readonly round: number;
}

/** A draft as the field shows it. Blocks that did not change keep their rows, and pictures last while a block has them. */
export class DraftView {
  readonly #canvas: Canvas;
  readonly #retain: (rows: readonly string[]) => void;
  #document = new Document([""]);
  #made: ReadonlyMap<Block, BlockRows> = new Map();
  #drawings = new Map<string, Drawing>();
  #retained: ReadonlySet<Drawing> = new Set();
  #last: { document: Document; stamp: Stamp; layout: FieldLayout } | undefined;

  constructor(canvas: Canvas, retain: (rows: readonly string[]) => void) {
    this.#canvas = {
      ...canvas,
      picture: (source, width) => this.#drawing(`${width}:${source}`, () => canvas.picture(source, width)),
      image: (path, width) => this.#drawing(`image:${width}:${path}`, () => canvas.image(path, width)),
    };
    this.#retain = retain;
  }

  get active(): boolean {
    return this.#last !== undefined;
  }

  /** What a draft means. As long as its lines are the same, so is the document. */
  read(lines: readonly string[]): Document {
    const { text } = this.#document;
    if (text.length !== lines.length || lines.some((line, index) => line !== text[index]))
      this.#document = new Document(lines, this.#document);
    return this.#document;
  }

  clear(): void {
    this.#made = new Map();
    this.#keepDrawings();
    this.#last = undefined;
  }

  layout(document: Document, width: number, stamp: Stamp): FieldLayout {
    const last = this.#last;
    const waited = last?.stamp.round !== stamp.round;
    // Pictures of another width go first: only so many may be there at a time.
    if (last?.stamp.epoch !== stamp.epoch || last.layout.width !== width) this.clear();
    else if (last.document === document && !waited) return last.layout;
    if (waited) for (const [key, { provisional }] of this.#drawings) if (provisional) this.#drawings.delete(key);
    const made = new Map<Block, BlockRows>();
    const rows: PlacedRow[] = [];
    const firstRows: number[] = [];
    document.lines.forEach(({ block, first }, line) => {
      if (line !== first) return;
      const known = made.get(block) ?? this.#made.get(block);
      const waits = waited && known?.provisional && !made.has(block);
      const of = known && !waits ? known : new BlockRows(block, width, this.#canvas);
      made.set(block, of);
      for (const row of of.rows) {
        const logicalLine = first + row.line;
        if (row.from === 0) firstRows.push(rows.length);
        const text = row.under ? "" : (document.text[logicalLine]?.slice(row.from, row.to) ?? "");
        rows.push({ logicalLine, startCol: row.from, length: text.length, text, first, row, of });
      }
    });
    this.#made = made;
    this.#keepDrawings();
    const layout = { width, lines: document.text, rows, firstRows };
    this.#last = { document, stamp, layout };
    return layout;
  }

  /** What a row shows with the cursor where it is. */
  show({ first, logicalLine, of, row }: PlacedRow, cursor: Point): Piece[] {
    const open = this.#document.lines[cursor.line]?.first === first ? this.#document.constructAt(cursor) : undefined;
    return of.show(row, open, logicalLine === cursor.line ? cursor.col : undefined);
  }

  columnOf(row: PlacedRow, cursor: Point): number {
    return columnOf(this.#canvas, this.show(row, cursor), cursor.col);
  }

  /** The place in the text that a column of a row shows; undefined under the text of a line. */
  placeAt({ rows }: FieldLayout, index: number, column: number, cursor: Point): Point | undefined {
    const row = rows[index];
    if (!row || row.row.under) return undefined;
    const { logicalLine: line, startCol } = row;
    const end = startCol + row.length;
    let col = placeAt(this.#canvas, this.show(row, cursor), column) ?? end;
    // Only a label can cross the edge of a row. A click past that edge belongs to its last character.
    const ahead = rows[index + 1];
    if (ahead?.logicalLine === line && !ahead.row.under) {
      col = Math.min(col, Math.max(startCol, end - 1));
      if (ahead.row.label && col >= ahead.row.label.from) return { line, col: ahead.row.label.from };
    }
    const { label } = row.row;
    if (label && col >= label.from && col < label.to) return { line, col: label.from };
    const at = [...this.#canvas.segment(row.text)].findLast((part) => startCol + part.index <= col);
    return { line, col: at && col < end ? startCol + at.index : Math.min(col, end) };
  }

  #drawing(key: string, draw: () => Drawing): Drawing {
    const drawing = this.#drawings.get(key) ?? draw();
    this.#drawings.set(key, drawing);
    return drawing;
  }

  /** Pictures that no block shows any more can go. */
  #keepDrawings(): void {
    const used = new Set([...this.#made.values()].flatMap(({ drawings }) => [...drawings]));
    for (const [key, drawing] of this.#drawings) if (!used.has(drawing)) this.#drawings.delete(key);
    if (used.size === this.#retained.size && [...used].every((drawing) => this.#retained.has(drawing))) return;
    this.#retained = used;
    this.#retain([...used].flatMap(({ lines }) => lines));
  }
}
