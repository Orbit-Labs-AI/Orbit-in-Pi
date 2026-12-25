import type { TuiMouseEvent } from "@earendil-works/pi-tui";
import type { Document } from "./document.ts";
import {
  draftOf,
  type FieldOptions,
  type LayoutLine,
  type NativeEditor,
  type Tui,
  type VisualLayout,
} from "./editor-host.ts";
import type { Place } from "./offer.ts";
import { cut, type Piece } from "./pieces.ts";
import type { Canvas, Drawing } from "./rows.ts";
import { DraftView, type FieldLayout } from "./view.ts";

/** Rows that hold a picture of the terminal's own cannot be cut or scrolled in the field. */
const IMAGE_ESCAPE = /\x1b_G|\x1b\]1337;/;
const LINK = /\x1b\]8;[^\x07\x1b]*(?:\x07|\x1b\\)/g;
const MAX_PICTURE_ROWS = 256;

type Paint = (piece: Piece) => string;

/** What one editor shows of its draft, and where in the text a place on the screen is. */
export class FieldScreen {
  readonly view: DraftView;
  readonly #editor: NativeEditor;
  readonly #tui: Tui;
  readonly #options: FieldOptions;
  readonly #canvas: Canvas;
  /** The draft that images were last looked for in. */
  #known: Document | undefined;
  /** The column that Up and Down keep to while they pass shorter rows. */
  #column: number | undefined;

  constructor(editor: NativeEditor, tui: Tui, options: FieldOptions) {
    this.#editor = editor;
    this.#tui = tui;
    this.#options = options;
    this.#canvas = this.#makeCanvas();
    this.view = new DraftView(this.#canvas, (rows) => options.retain(rows));
  }

  layout(width: number, epoch: string, round: number): FieldLayout {
    const { lines } = this.#editor.state;
    const document = this.view.read(lines.length ? lines : [""]);
    if (this.#known !== document) this.#options.changed();
    this.#known = document;
    return this.view.layout(document, width, { epoch, round });
  }

  clear(): void {
    if (!this.view.active) return;
    this.view.clear();
    this.#options.clear();
  }

  draw(layout: FieldLayout, [start, end, cursorRow]: [number, number, number]): LayoutLine[] {
    const cursor = draftOf(this.#editor);
    const { measure, slice } = this.#canvas;
    const theme = this.#options.theme();
    const paint: Paint = ({ drawn, styles, text }) =>
      text && (drawn ?? styles.reduceRight((shown, style) => theme[style](shown), text));
    return layout.rows.slice(start, end).map((row, offset) => {
      const pieces = this.view.show(row, cursor);
      if (start + offset === cursorRow) {
        const line = this.#underCursor(pieces, cursor.col, paint);
        const fits = measure(line.text) + Number(layout.width < 2) <= layout.width;
        return { ...(fits ? line : { text: "", cursorPos: 0 }), hasCursor: true };
      }
      const text = pieces.map(paint).join("");
      return { text: measure(text) <= layout.width ? text : slice(text, 0, layout.width), hasCursor: false };
    });
  }

  /** Draws what is offered at the cursor, dim because it is not in the text: a marker before it, closing signs beside. */
  offered(lines: LayoutLine[], marker: Place | undefined, closing: string): LayoutLine[] {
    const line = lines.find(({ hasCursor }) => hasCursor);
    const { mark } = this.#options.theme();
    if (line && marker) {
      line.text = mark(this.#glyphs(marker));
      line.cursorPos = line.text.length;
    }
    // The cursor keeps a column of its own: a sign under it would look like one in the text.
    if (line && closing) line.text += ` ${mark(closing)}`;
    return lines;
  }

  /** Whether signs have room beside the cursor on its row. */
  fits(signs: string): boolean {
    const editor = this.#editor;
    const layout = editor.getVisualLayout(editor.lastWidth);
    const column = this.#columnAt(layout, editor.findCurrentVisualLine(layout));
    return column + 1 + this.#canvas.measure(signs) <= editor.lastWidth;
  }

  /** The bottom border names the key that shows the source, wherever it would change what one sees. */
  bordered(border: string, width: number): string {
    const key = this.#options.sourceKey();
    if (!key || !this.view.read(this.#editor.state.lines).marked) return border;
    const { measure, plain, slice } = this.#canvas;
    const label = this.#options.rendered() ? ` ${key} for source ` : ` source · ${key} to render `;
    const rest = width - measure(label) - 2;
    // Pi may say in the middle of the border how many lines are below.
    if (rest < 1 || !/^─*$/.test(plain(slice(border, rest, width)))) return border;
    return slice(border, 0, rest) + this.#options.theme().mark(label) + this.#editor.borderColor("──");
  }

  /** Moves the cursor from one row to another. It keeps its column, also the one behind an offered marker. */
  moveTo(layout: FieldLayout, current: number, target: number, marker: Place | undefined): void {
    const editor = this.#editor;
    const cursor = draftOf(editor);
    const offered = marker ? this.#canvas.measure(this.#glyphs(marker)) : 0;
    const kept = editor.preferredVisualCol === this.#column ? this.#column : undefined;
    const column = kept ?? this.#columnAt(layout, current) + offered;
    const step = Math.sign(target - current);
    const enters = (index: number): boolean => {
      const place = this.view.placeAt(layout, index, column, cursor);
      if (!place || Math.sign(editor.findVisualLineAt(layout, place.line, place.col) - current) !== step) return false;
      editor.state.cursorLine = place.line;
      editor.setCursorCol(place.col);
      editor.preferredVisualCol = this.#column = column;
      return true;
    };
    // Past a picture to the next text, or back to the last text before the end.
    for (let index = target; step && layout.rows[index]; index += step) if (enters(index)) return;
    for (let index = target - step; (index - current) * step > 0; index -= step) if (enters(index)) return;
  }

  /** Puts the cursor on the character that was clicked; false where the click is not on the text. */
  click({ button, type, width, x, y }: TuiMouseEvent, layout: FieldLayout): boolean {
    const editor = this.#editor;
    if (type !== "click" || button !== "left" || y <= 0 || y > editor.renderedVisibleLineCount) return false;
    const column = Math.max(0, x - Math.min(editor.paddingX, Math.max(0, Math.floor((width - 1) / 2))));
    // A click on a picture under a line goes to that line.
    let row = editor.scrollOffset + y - 1;
    while (layout.rows[row]?.row.under) row--;
    const place = this.view.placeAt(layout, row, column, draftOf(editor));
    if (place) {
      editor.state.cursorLine = place.line;
      editor.setCursorCol(place.col);
      editor.lastAction = null;
      editor.exitHistoryBrowsing();
      if (editor.isShowingAutocomplete()) editor.updateAutocomplete();
    }
    return true;
  }

  /** The column of the cursor on its row, which is one of Pi's own while the source shows. */
  #columnAt(layout: VisualLayout | FieldLayout, index: number): number {
    const cursor = draftOf(this.#editor);
    const row = layout.rows[index];
    if (!row) return 0;
    if ("of" in row) return this.view.columnOf(row, cursor);
    return this.#canvas.measure(row.text.slice(0, cursor.col - row.startCol));
  }

  /** An offered marker as it will look, or as much of its end as a narrow field has room for. */
  #glyphs({ col, draft, line }: Place): string {
    const { measure, slice } = this.#canvas;
    const source = draft.text[line]?.slice(0, col) ?? "";
    const spans = draft.lines[line]?.block.lines[0]?.spans ?? [];
    const rendered = spans.map(({ from, shown, to }) => (typeof shown === "string" ? shown : source.slice(from, to)));
    const all = this.#options.rendered() ? rendered.join("") : source;
    const room = this.#editor.lastWidth - Number(this.#editor.lastWidth < 2);
    return slice(all, Math.max(0, measure(all) - room), room);
  }

  /** The character under the cursor stands in the row without colors, where Pi's editor marks it. */
  #underCursor(pieces: readonly Piece[], col: number, paint: Paint): { text: string; cursorPos: number } {
    let text = "";
    let cursorPos: number | undefined;
    for (const piece of pieces) {
      if (cursorPos !== undefined || !piece.text || piece.to <= col) {
        text += paint(piece);
        continue;
      }
      const at = piece.whole ? 0 : Math.max(0, col - piece.from);
      const [under] = this.#canvas.segment(piece.text.slice(at));
      const next = piece.whole ? piece.text.length : at + (under?.segment.length ?? 0);
      if (at) text += paint(cut(this.#canvas, piece, 0, at));
      cursorPos = text.length;
      text += piece.text.slice(at, next);
      if (next < piece.text.length) text += paint(cut(this.#canvas, piece, next, piece.text.length));
    }
    return { text, cursorPos: cursorPos ?? text.length };
  }

  #makeCanvas(): Canvas {
    const { sliceByColumn, stripTerminalSequences, visibleWidth } = this.#tui;
    const options = this.#options;
    // A link in the field is edited by a click, not opened.
    const clean = ({ lines, provisional }: Drawing, width: number): Drawing => {
      const rows = lines.map((line) => line.replace(LINK, ""));
      const fits = rows.every((row) => visibleWidth(row) <= width && !IMAGE_ESCAPE.test(row));
      const end = (row: string): number => visibleWidth(stripTerminalSequences(row).trimEnd());
      return {
        lines:
          fits && rows.length <= MAX_PICTURE_ROWS
            ? rows.map((row) => `${sliceByColumn(row, 0, end(row), true)}\x1b[0m`)
            : [],
        provisional,
      };
    };
    return {
      measure: visibleWidth,
      slice: (text, from, columns) => sliceByColumn(text, from, columns, true),
      segment: (text) => this.#editor.segment(text, "grapheme"),
      plain: stripTerminalSequences,
      highlight: (code, language) => options.theme().highlightCode?.(code, language || undefined) ?? [],
      picture: (source, width) => clean(options.picture(source, width), width),
      image: (path, width) => clean(options.image(path, width), width),
    };
  }
}
