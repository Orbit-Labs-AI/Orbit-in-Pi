import {
  compositeTuiLine,
  sliceByColumn,
  stripTerminalSequences,
  TuiAltScreen,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { patchMethods, type MethodPatch } from "./patch.ts";
import { chatArea, type DrawnScreen, type Layout } from "./selected-rows.ts";
import { placeIn, type ChatPlace } from "./selections.ts";

/** A passage of the chat that is marked. */
export interface Mark {
  /** The columns it takes in each of its rows, and in a table in each of its cells. */
  readonly spans: readonly { readonly row: number; readonly from: number; readonly to: number }[];
  /** Stands beside the passage; empty for one without. */
  readonly label: string;
  readonly outline?: boolean;
}

interface MarksOptions<T extends Mark> {
  /** What is marked in a layout that is about to be drawn. */
  marks(layout: Layout): readonly T[];
  /** The code that starts the background of a passage. */
  background(): string;
  /** A label as it is drawn, in as many cells. */
  badge(label: string): string;
}

/** Private members of Pi's fullscreen screen, which colors the finds of a search in finished rows. */
interface PaintedScreen extends DrawnScreen {
  applySearchHighlights(rows: string[], layout: Layout): string[];
}

/** Cells of one row of the screen. */
interface Spot<T> {
  readonly y: number;
  readonly left: number;
  readonly right: number;
  readonly mark: T;
}

/**
 * Marks passages in the rows Pi has laid out, in every frame. Painted there, a mark moves with its text, is not in what is
 * copied, and leaves the mouse alone, which an overlay would take. Only the background changes: in the cells of a picture
 * the color of the text is the number of the picture.
 */
export class ChatMarks<T extends Mark> {
  readonly #options: MarksOptions<T>;
  readonly #patch: MethodPatch | undefined;
  #spots: Spot<T>[] = [];
  #placed: { readonly mark: T; readonly place: ChatPlace }[] = [];

  constructor(options: MarksOptions<T>) {
    this.#options = options;
    // SAFETY: a private method of the class; patchMethods replaces it only when it is there.
    const prototype = TuiAltScreen.prototype as unknown as PaintedScreen;
    const paint = (rows: string[], layout: Layout): string[] => this.#paint(rows, layout);
    this.#patch = patchMethods(prototype, { owner: "marks" }, (native) => ({
      applySearchHighlights(rows, layout) {
        return native.applySearchHighlights.call(this, paint(rows, layout), layout);
      },
    }));
  }

  /** What is marked in a cell of the screen. */
  at(x: number, y: number): T | undefined {
    return this.#spots.findLast((spot) => spot.y === y && x >= spot.left && x < spot.right)?.mark;
  }

  /** Where the first passage stands that is meant, as it was drawn last. */
  place(meant: (mark: T) => boolean): ChatPlace | undefined {
    return this.#placed.find(({ mark }) => meant(mark))?.place;
  }

  dispose(): void {
    this.#patch?.undo();
  }

  #paint(rows: string[], layout: Layout): string[] {
    this.#spots = [];
    this.#placed = [];
    const area = chatArea({ currentLayout: layout });
    const marks = area ? this.#options.marks(layout) : [];
    if (!area || !marks.length) return rows;
    const { rect, view } = area;
    const painted = [...rows];
    /** Puts something over cells of a row that belong to a mark. */
    const put = (mark: T, y: number, left: number, right: number, text: string): void => {
      const row = painted[y] ?? "";
      painted[y] = compositeTuiLine(row, text, left, right - left, Math.max(right, visibleWidth(row)));
      this.#spots.push({ y, left, right, mark });
    };
    for (const mark of marks) {
      const inView = mark.spans.map(({ row }) => row - view.scrollTop);
      this.#placed.push({ mark, place: placeIn(area, Math.min(...inView), Math.max(...inView)) });
      mark.spans.forEach(({ from, to }, index) => {
        const y = inView[index] ?? -1;
        const [left, right] = [rect.x + from, rect.x + to];
        if (y < 0 || y >= rect.height || right <= left) return;
        const text = sliceByColumn(painted[rect.y + y] ?? "", left, right - left, true);
        put(mark, rect.y + y, left, right, this.#tinted(text, mark.outline));
      });
    }
    const ends = new Map<number, number>();
    /** The column behind the text of a row and the labels that stand there already. The last one is for the scroll bar. */
    const endOf = (y: number): number => {
      const cells = sliceByColumn(rows[y] ?? "", rect.x, rect.width - 1, true);
      return ends.get(y) ?? rect.x + visibleWidth(stripTerminalSequences(cells).trimEnd());
    };
    for (const { mark, place } of this.#placed) {
      const { chat } = place;
      const [first, last] = [Math.max(place.rows.first, chat.first), Math.min(place.rows.last, chat.last)];
      if (!mark.label || first > last) continue;
      const width = visibleWidth(mark.label);
      const free = chat.right - 1 - width;
      // A row of the passage with room behind its text, the last one first; else an empty row below or above it.
      const own = Array.from({ length: last - first + 1 }, (_, index) => last - index).find((y) => endOf(y) < free);
      const y = own ?? [last + 1, first - 1].find((y) => y >= chat.first && y <= chat.last && endOf(y) === rect.x);
      if (y === undefined) continue;
      const below = rect.x + (mark.spans.at(-1)?.to ?? 0) - width;
      const left = own === undefined ? Math.max(rect.x, Math.min(free, below)) : endOf(y) + 1;
      put(mark, y, left, left + width, this.#options.badge(mark.label));
      ends.set(y, left + width);
    }
    return painted;
  }

  #tinted(text: string, outline = false): string {
    const background = outline ? "\x1b[4;53;7m" : this.#options.background();
    return background + text.replace(/\x1b\[[\d;:]*m/g, (code) => code + background);
  }
}
