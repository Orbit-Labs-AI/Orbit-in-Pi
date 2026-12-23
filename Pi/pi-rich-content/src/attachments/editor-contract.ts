import type { EditorCore } from "../host/editor.ts";
/** One entry of Pi's completion list; `trigger` is the `@` that opened a file search and stays out of the text. */
export interface CompletionItem {
  readonly value: string;
  readonly trigger?: string;
}

/** Pi's editor with its private members; patchMethods checks the methods before any is replaced. */
type Optional = "state" | "lastAction" | "cancelAutocomplete" | "exitHistoryBrowsing" | "pushUndoSnapshot";
export interface PromptEditor extends Omit<EditorCore, Optional>, Partial<Pick<EditorCore, Optional>> {
  /** Where Pi inserted the last completion whose trigger it removed. */
  readonly removedTrigger?: { line: number; col: number };
  /** -1 while the text is the user's own draft. */
  readonly historyIndex?: number;
  setText(text: string): void;
  setTextInternal(text: string, cursorPlacement?: "start" | "end"): void;
  insertTextAtCursorInternal(text: string): void;
  insertCompletion(item: CompletionItem, prefix: string): void;
  handlePaste(text: string): void;
  addToHistory(text: string): void;
  navigateHistory(direction: 1 | -1): void;
}
