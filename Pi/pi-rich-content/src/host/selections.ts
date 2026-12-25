import { Markdown, TuiAltScreen } from "@earendil-works/pi-tui";
import { patchMethods, type MethodPatch } from "./patch.ts";
import {
  chatArea,
  selectedComponents,
  type CellPlace,
  type DrawnScreen,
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
interface MouseReport {
  readonly button: number;
  readonly x: number;
  readonly y: number;
  readonly release: boolean;
}

/** Private members of Pi's fullscreen screen, which selects text with the mouse; checked before the first is replaced. */
interface SelectingScreen extends DrawnScreen {
  readonly selectionPressActive: boolean;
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

interface SelectionEvents {
  /** The button went down there, and a selection there was is about to go. */
  pressed(x: number, y: number): void;
  /** The user let go there with some text of the chat selected. */
  made(x: number, y: number): void;
}

/** Rows left above a passage that is brought into view. */
const MARGIN = 3;
/** A pointer that moves with a button held down says so with this bit. */
const MOTION = 32;
export const LINE_END = Number.MAX_SAFE_INTEGER;

/** What the user selects in the chat with the mouse. Pi has the mouse only in fullscreen mode. */
export abstract class Selections<T = unknown> {
  protected abstract capture(selected: Selected): T;
  readonly #patch: MethodPatch | undefined;
  /** Pi hands extensions a stand-in for its screen; the one that hears the mouse is the screen itself. */
  #screen: SelectingScreen | undefined;
  /** What was made of the selection when the button was let go. */
  #held: { readonly copied: string; readonly bounds: Bounds; readonly value: T } | undefined;
  #layout: DrawnScreen["currentLayout"];

  constructor(events: SelectionEvents) {
    // SAFETY: private members of the class; patchMethods replaces the one only when all of them are there.
    const prototype = TuiAltScreen.prototype as unknown as SelectingScreen;
    const heard = (screen: SelectingScreen): void => {
      this.#screen = screen;
    };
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
          heard(this);
          const selecting = this.selectionPressActive;
          if (!event.release && (event.button & MOTION) === 0) events.pressed(event.x, event.y);
          copied = undefined;
          native.handleMouseEvent.call(this, event);
          if (selecting && event.release && chosen()) events.made(event.x, event.y);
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

  get place(): { readonly rows: Rows; readonly chat: Rows & { left: number; right: number } } | undefined {
    const bounds = this.#bounds;
    const area = this.#screen && chatArea(this.#screen);
    if (!bounds || !area) return undefined;
    const { rect, view } = area;
    const top = rect.y - view.scrollTop;
    const rows = { first: top + bounds.start.row, last: top + bounds.end.row };
    const chat = { first: rect.y, last: rect.y + rect.height - 1, left: rect.x, right: rect.x + rect.width };
    return rows.last >= chat.first && rows.first <= chat.last ? { rows, chat } : undefined;
  }

  /** Every text of the chat, whether it is in view or not. */
  protected texts(): ShownText[] {
    const scrollView = this.#screen && chatArea(this.#screen)?.view;
    return scrollView ? this.#textsIn({ start: { row: 0, scrollView }, end: { row: LINE_END } }) : [];
  }

  /** Selects what stands between two places of the chat, and brings it into view. */
  protected select(from: CellPlace, to: CellPlace | undefined, matches: (text: string) => boolean): boolean {
    const screen = this.#screen;
    const scrollView = screen && chatArea(screen)?.view;
    if (!screen || !scrollView) return false;
    screen.resetTextSelection();
    if (to) this.#mark(from, to, scrollView);
    const text = screen.getActiveSelectionText();
    const selected = !!text && matches(text) && this.#hold(text);
    if (!selected) this.#clear();
    scrollView.scrollTo(Math.max(0, from.row - MARGIN));
    screen.requestRender();
    return selected;
  }

  dispose(): void {
    this.#patch?.undo();
    this.#screen = undefined;
  }

  #clear(): void {
    this.#held = undefined;
    this.#screen?.resetTextSelection();
    this.#screen?.requestRender();
  }

  #textsIn(selection: Selection): ShownText[] {
    let message: ShownComponent | undefined;
    return selectedComponents(this.#screen?.currentLayout?.root, selection).flatMap((shown) => {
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
    const { selectionAnchor, selectionFocus } = screen;
    const copy = (first: CellPlace, last: CellPlace): string => {
      this.#mark(first, last, scrollView);
      return screen.getActiveSelectionText() ?? "";
    };
    try {
      this.#held = { copied: text, bounds, value: this.capture({ copied: text, from, to, texts: this.texts(), copy }) };
    } finally {
      Object.assign(screen, { selectionAnchor, selectionFocus });
    }
    this.#layout = screen.currentLayout;
    return true;
  }

  /** The selection as it was let go of. Once other text stands there, it goes, and what was made of it. */
  get #bounds(): Bounds | undefined {
    const [screen, held] = [this.#screen, this.#held];
    const bounds = screen?.getSelectionBounds();
    if (!screen?.currentLayout || !held || !bounds) return undefined;
    if (bounds.start.row !== held.bounds.start.row || bounds.end.row !== held.bounds.end.row) return undefined;
    if (this.#layout !== screen.currentLayout) {
      this.#layout = screen.currentLayout;
      if (screen.getActiveSelectionText() !== held.copied) {
        this.#clear();
        return undefined;
      }
    }
    return bounds;
  }
}
