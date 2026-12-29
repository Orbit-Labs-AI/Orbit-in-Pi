import type { MarkdownTheme, TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import type { EditorCore } from "../host/editor.ts";
import type { Draft } from "./edits.ts";
import type { Drawing } from "./rows.ts";

export type Tui = typeof import("@earendil-works/pi-tui");

interface VisualRow {
  readonly logicalLine: number;
  readonly startCol: number;
  readonly length: number;
  readonly text: string;
}

export interface VisualLayout {
  readonly rows: readonly VisualRow[];
  readonly firstRows: readonly number[];
}

export interface LayoutLine {
  text: string;
  hasCursor: boolean;
  cursorPos?: number;
}

/** Pi's editor with its private members. It keeps the text, the cursor and the undo stack; nothing here holds a copy. */
export interface NativeEditor extends EditorCore {
  pastes: Map<number, string>;
  paddingX: number;
  lastWidth: number;
  scrollOffset: number;
  renderedVisibleLineCount: number;
  isInPaste: boolean;
  jumpMode: string | null;
  preferredVisualCol: number | null;
  borderColor: (text: string) => string;
  onChange?: (text: string) => void;
  isShowingAutocomplete(): boolean;
  /** Whether the text before the cursor asks for a list, such as one of files after `@`. */
  isInTriggerContext(): boolean;
  updateAutocomplete(): void;
  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined;
  getVisualLayout(width: number): VisualLayout;
  findCurrentVisualLine(layout: VisualLayout): number;
  findVisualLineAt(layout: VisualLayout, line: number, col: number): number;
  isOnLastVisualLine(): boolean;
  layoutRows(layout: VisualLayout, start: number, end: number, cursorRow: number): LayoutLine[];
  moveToVisualLine(layout: VisualLayout, current: number, target: number): void;
  renderBottomBorder(width: number, hiddenLineCount: number): string;
  addNewLine(): void;
  handleBackspace(): void;
  handleTabCompletion(): void;
  insertCharacter(character: string, skipUndoCoalescing?: boolean): void;
  insertTextAtCursorInternal(text: string): void;
  insertYankedText(text: string): void;
  expandPasteMarkers(text: string): string;
  invalidate(): void;
}

/** The draft in an editor. Its lines are the editor's own, which it changes in place. */
export const draftOf = ({ state }: NativeEditor): Draft => ({
  lines: state.lines,
  line: state.cursorLine,
  col: state.cursorCol,
});

/** The prompt's own editor, which sees every key first and knows Pi's shortcuts. */
export interface PromptField extends NativeEditor {
  keybindings: { matches(data: string, action: string): boolean; getUserBindings(): object };
  onExtensionShortcut?: (data: string) => boolean;
  handleInput(data: string): void;
}

export interface FieldOptions {
  /** Whether Markdown shows as it will look; the field shows its source otherwise. */
  rendered(): boolean;
  /** Whether the keys know lists, quotes, code and formulas. */
  assists(): boolean;
  /** False while another extension has an editor of its own in place, even one made from Pi's. */
  nativeEditor(): boolean;
  /** The key that switches between the rendered text and its source, as it is written on this platform. */
  sourceKey(): string;
  theme(): MarkdownTheme & { mark(text: string): string };
  /** Changes with everything besides the text that makes drawings stale. */
  epoch(): string | number;
  changed(): void;
  picture(source: string, width: number): Drawing;
  image(path: string, width: number): Drawing;
  /** The rows of every picture that is or was just shown; those in none of them can go. */
  retain(rows: readonly string[]): void;
  clear(): void;
  invalidate(): void;
  /** The field gave way to Pi's own editor because of an error. */
  failed(error: unknown): void;
}
