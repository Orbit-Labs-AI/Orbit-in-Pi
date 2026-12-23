/** Private prompt editor members shared by attachment chips and Markdown input. */
export interface EditorCore {
  state: { lines: string[]; cursorLine: number; cursorCol: number };
  lastAction: string | null;
  getText(): string;
  getCursor(): { line: number; col: number };
  setCursorCol(col: number): void;
  render(width: number): readonly string[];
  segment(text: string, mode: "grapheme" | "word"): Iterable<Intl.SegmentData>;
  cancelAutocomplete(): void;
  pushUndoSnapshot(): void;
  exitHistoryBrowsing(): void;
}
