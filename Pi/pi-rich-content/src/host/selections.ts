import { Markdown, TuiAltScreen } from "@earendil-works/pi-tui";
import { patchMethods, type MethodPatch } from "./patch.ts";
import {
  chatArea,
  selectedComponents,
  type CellPlace,
  type DrawnScreen,
  type Layout,
  type Selection,
  type ShownComponent,
} from "./selected-rows.ts";

interface Point {
  readonly row: number;
  readonly col: number;
  readonly scrollView?: object;
  /** The column behind the last one, instead of the last one itself. */
  readonly boundary?: boolean;
}
interface Bounds {
  readonly start: Point;
  readonly end: Point;
}
export interface MouseReport {
  readonly button: number;
  readonly x: number;
  readonly y: number;
  readonly release: boolean;
}

/** Private members of Pi's fullscreen screen, which selects text with the mouse; checked before the first is replaced. */
interface SelectingScreen extends DrawnScreen {
  readonly selectionPressActive: boolean;
  readonly mouseCapture?: unknown;
  readonly mousePressTarget?: unknown;
  readonly selectionDragged?: boolean;
  selectionAnchor?: Point | undefined;
  selectionFocus?: Point | undefined;
  getSelectionBounds(): Bounds | undefined;
  getSelectionColumns(line: string, row: number, selection: Bounds): { readonly start: number; readonly end: number };
  getSelectionSourceLine(point: Point): string;
  getActiveSelectionText(): string | undefined;
  handleMouseEvent(event: MouseReport): void;
  copyTextToClipboard(text: string): Promise<boolean>;
  resetTextSelection(): void;
  requestRender(): void;
}

/** Rows of the screen: the first and the last one that something takes. */
interface Rows {
  readonly first: number;
  readonly last: number;
}

/** Where a passage stands on the screen, also when it is scrolled out of view, and what of the screen the chat takes. */
export interface ChatPlace {
  readonly rows: Rows;
  readonly chat: Rows & { readonly left: number; readonly right: number };
}

/** Where these rows of the chat's screen part are; the first row in view is 0. */
export function placeIn({ rect }: NonNullable<ReturnType<typeof chatArea>>, first: number, last: number): ChatPlace {
  return {
    rows: { first: rect.y + first, last: rect.y + last },
    chat: { first: rect.y, last: rect.y + rect.height - 1, left: rect.x, right: rect.x + rect.width },
  };
}

/** A text in Markdown that the chat shows, and the message it is part of. */
export interface ShownText extends ShownComponent {
  readonly component: Markdown;
  readonly message: object | undefined;
}

/** What the user selected in the chat, between two places of its rows. */
export interface Selected {
  readonly copied: string;
  readonly from: CellPlace;
  readonly to: CellPlace;
  /** Every text of the chat. */
  readonly texts: readonly ShownText[];
  /** What Copy gives of the rows between two places. */
  copy(from: CellPlace, to: CellPlace): string;
}

/** What was made of a selection when the button was let go. */
interface Held<T> {
  readonly copied: string;
  readonly bounds: Bounds;
  readonly value: T;
}

interface SelectionEvents {
  /** A gesture owned by a block picker rather than Pi. */
  pointer?(event: MouseReport): boolean;
  /** The button went down there, and a selection there was is about to go. */
  pressed(x: number, y: number): void;
  /** The user let go there with some text of the chat selected. */
  made(x: number, y: number): void;
  /** A click there that selected no text, on nothing that takes clicks itself. True for one that was taken. */
  clicked(x: number, y: number): boolean;
}

/** Rows left above a passage that is brought into view. */
const MARGIN = 3;
/** A pointer that moves with a button held down says so with this bit. */
const MOTION = 32;
export const LINE_END = Number.MAX_SAFE_INTEGER;

/** What the user selects in the chat with the mouse. Pi has the mouse only in fullscreen mode. */
export abstract class Selections<T = unknown> {
  protected abstract capture(selected: Selected): T;
  /** Where something that was selected stands by now. */
  protected abstract locate(value: T): { readonly from: CellPlace; readonly to: CellPlace } | undefined;
  readonly #patch: MethodPatch | undefined;
  readonly #drawing: () => object | undefined;
  #held: Held<T> | undefined;
  #layout: DrawnScreen["currentLayout"];
  /** The texts of the layout that was looked at last. Its rows do not change any more. */
  #read:
    | { readonly layout: Layout; readonly texts: readonly ShownText[]; readonly content?: readonly string[] }
    | undefined;

  /** `drawing` gives the screen in use while that is a fullscreen one, also before anybody has touched the mouse. */
  constructor(events: SelectionEvents, drawing: () => object | undefined) {
    this.#drawing = drawing;
    // SAFETY: private members of the class; patchMethods replaces the one only when all of them are there.
    const prototype = TuiAltScreen.prototype as unknown as SelectingScreen;
    let copied: string | undefined;
    const chosen = (): boolean => this.#hold(copied);
    this.#patch = patchMethods(
      prototype,
      {
        owner: "selections",
        needs: ["getSelectionBounds", "getSelectionColumns", "getSelectionSourceLine", "resetTextSelection"],
      },
      (native) => ({
        copyTextToClipboard(text) {
          copied = text;
          return native.copyTextToClipboard.call(this, text);
        },
        handleMouseEvent(event) {
          const selecting = this.selectionPressActive;
          // Select can open on the press of a native bar. Pi must still receive that bar's release.
          if (!selecting && !this.mouseCapture && !this.mousePressTarget && events.pointer?.(event)) return;
          if (!event.release && (event.button & MOTION) === 0) events.pressed(event.x, event.y);
          copied = undefined;
          native.handleMouseEvent.call(this, event);
          if (selecting && event.release) {
            if (chosen()) events.made(event.x, event.y);
            // A link or component clears the anchor; an overlay such as Search has no scroll view.
            else if (this.selectionAnchor?.scrollView && !this.selectionDragged && events.clicked(event.x, event.y))
              this.resetTextSelection();
          }
          copied = undefined;
        },
      }),
    );
  }

  take(): T | undefined {
    const selected = this.#bounds && this.#held?.value;
    this.#clear();
    return selected;
  }

  /** Pi knows a selection by its rows. When something above it gets taller, it goes along with its words. */
  follow(): void {
    void this.#bounds;
  }

  get place(): ChatPlace | undefined {
    const bounds = this.#bounds;
    const area = this.#screen && chatArea(this.#screen);
    if (!bounds || !area) return undefined;
    const { scrollTop } = area.view;
    const place = placeIn(area, bounds.start.row - scrollTop, bounds.end.row - scrollTop);
    const { chat, rows } = place;
    return rows.last >= chat.first && rows.first <= chat.last ? place : undefined;
  }

  /** Every text of the chat in a layout, whether it is in view or not. */
  texts(layout = this.#screen?.currentLayout): readonly ShownText[] {
    if (!layout) return [];
    if (this.#read?.layout !== layout) {
      const { view: scrollView, content } = chatArea({ currentLayout: layout }) ?? {};
      const all = { start: { row: 0, scrollView }, end: { row: LINE_END } };
      const texts =
        content && content === this.#read?.content ? this.#read.texts : scrollView ? this.#textsIn(layout, all) : [];
      this.#read = { layout, texts, content };
    }
    return this.#read.texts;
  }

  /** What Pi would copy there, without moving the user's selection. */
  copy(from: CellPlace, to: CellPlace): string {
    const screen = this.#screen;
    const scrollView = screen && chatArea(screen)?.view;
    if (!screen || !scrollView) return "";
    const { selectionAnchor, selectionFocus } = screen;
    try {
      this.#mark(from, to, scrollView);
      return screen.getActiveSelectionText() ?? "";
    } finally {
      Object.assign(screen, { selectionAnchor, selectionFocus });
    }
  }

  /** Selects what stands between two places of the chat, and brings it into view. */
  protected select(from: CellPlace, to: CellPlace, matches: (text: string) => boolean): boolean {
    const screen = this.#screen;
    const scrollView = screen && chatArea(screen)?.view;
    if (!screen || !scrollView) return false;
    screen.resetTextSelection();
    this.#mark(from, to, scrollView);
    const text = screen.getActiveSelectionText();
    const selected = !!text && matches(text) && this.#hold(text);
    if (!selected) this.#clear();
    scrollView.scrollTo(Math.max(0, from.row - MARGIN));
    screen.requestRender();
    return selected;
  }

  dispose(): void {
    this.#patch?.undo();
    this.#read = undefined;
  }

  get #screen(): SelectingScreen | undefined {
    // SAFETY: patchMethods found the members there; Pi's stand-in for its screen passes all of them on.
    return this.#patch && (this.#drawing() as SelectingScreen | undefined);
  }

  #clear(): void {
    this.#held = undefined;
    this.#screen?.resetTextSelection();
    this.#screen?.requestRender();
  }

  #textsIn(layout: Layout, selection: Selection): ShownText[] {
    let message: ShownComponent | undefined;
    return selectedComponents(layout.root, selection).flatMap((shown) => {
      const { component, top } = shown;
      if ("messageId" in component) message = shown;
      if (!(component instanceof Markdown)) return [];
      const inside = message && top < message.top + message.rows.length;
      return [{ ...shown, component, message: inside ? message?.component : undefined }];
    });
  }

  #mark(from: CellPlace, to: CellPlace, scrollView: object): void {
    if (!this.#screen) return;
    this.#screen.selectionAnchor = { row: from.row, col: from.column, scrollView };
    this.#screen.selectionFocus = { row: to.row, col: to.column, scrollView, boundary: true };
  }

  #hold(copied?: string): boolean {
    this.#held = undefined;
    const screen = this.#screen;
    const bounds = screen?.getSelectionBounds();
    const scrollView = bounds?.start.scrollView;
    if (!screen || !bounds || !scrollView || scrollView !== screen.currentLayout?.primaryScrollView) return false;
    const text = copied ?? screen.getActiveSelectionText();
    if (!text?.trim()) return false;
    const place = (point: Point, end: "start" | "end"): CellPlace => {
      const columns = screen.getSelectionColumns(screen.getSelectionSourceLine(point), point.row, bounds);
      return { row: point.row, column: columns[end] };
    };
    const [from, to] = [place(bounds.start, "start"), place(bounds.end, "end")];
    const copy = (first: CellPlace, last: CellPlace): string => this.copy(first, last);
    this.#held = { copied: text, bounds, value: this.capture({ copied: text, from, to, texts: this.texts(), copy }) };
    this.#layout = screen.currentLayout;
    return true;
  }

  /** Selects the same words again where they stand by now. */
  #move(screen: SelectingScreen, held: Held<T>): Bounds | undefined {
    const place = this.locate(held.value);
    // The same words may have taken this passage's old rows.
    if (
      (!place || (place.from.row === held.bounds.start.row && place.to.row === held.bounds.end.row)) &&
      screen.getActiveSelectionText() === held.copied
    )
      return held.bounds;
    const scrollView = chatArea(screen)?.view;
    if (!place || !scrollView) return undefined;
    this.#mark(place.from, place.to, scrollView);
    const bounds = screen.getSelectionBounds();
    if (!bounds || screen.getActiveSelectionText() !== held.copied) return undefined;
    this.#held = { ...held, bounds };
    screen.requestRender();
    return bounds;
  }

  /** The selection as it was let go of. Once its words are not there any more, it goes, and what was made of it. */
  get #bounds(): Bounds | undefined {
    const [screen, held] = [this.#screen, this.#held];
    const bounds = screen?.getSelectionBounds();
    if (!screen?.currentLayout || !held || !bounds) return undefined;
    if (bounds.start.row !== held.bounds.start.row || bounds.end.row !== held.bounds.end.row) return undefined;
    if (this.#layout !== screen.currentLayout) {
      const before = this.#layout && chatArea({ currentLayout: this.#layout })?.content;
      this.#layout = screen.currentLayout;
      if (before && before === chatArea(screen)?.content) return bounds;
      const moved = this.#move(screen, held);
      if (!moved) this.#clear();
      return moved;
    }
    return bounds;
  }
}
