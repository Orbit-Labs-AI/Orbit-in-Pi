import type { TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import type { EditorCore } from "../host/editor.ts";
export type Tui = typeof import("@earendil-works/pi-tui");
export interface VisualRow {
  logicalLine: number;
  startCol: number;
  length: number;
  text: string;
}
export interface VisualLayout {
  lines: readonly string[];
  rows: readonly VisualRow[];
  firstRows: readonly number[];
}
export interface LayoutLine {
  text: string;
  hasCursor: boolean;
  cursorPos?: number;
}
// No live source/state projection is ever swapped into the editor.
export interface NativeEditor extends EditorCore {
  pastes: Map<number, string>;
  lastWidth: number;
  scrollOffset: number;
  renderedVisibleLineCount: number;
  isInPaste: boolean;
  jumpMode: string | null;
  preferredVisualCol: number | null;
  tui: { requestRender(): void };
  onChange?: (text: string) => void;
  isShowingAutocomplete(): boolean;
  handleInput(data: string): void;
  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined;
  getVisualLayout(width: number): VisualLayout;
  layoutRows(layout: VisualLayout, start: number, end: number, cursorRow: number): LayoutLine[];
  moveToVisualLine(layout: VisualLayout, current: number, target: number): void;
  invalidate(): void;
}
export interface RenderedBlock {
  lines: readonly string[] | undefined;
  provisional: boolean;
}
export interface RichInputOptions {
  enabled(): boolean;
  assist(): boolean;
  /** False for ANY existing custom editor factory, even one returning CustomEditor. */
  nativeEditor(): boolean;
  epoch(): number;
  changed(): void;
  render(source: string, width: number): RenderedBlock;
  /** The rows of every block that is or was just shown; pictures in none of them can go. */
  retain(rows: readonly string[]): void;
  clear(): void;
  invalidate(): void;
}
