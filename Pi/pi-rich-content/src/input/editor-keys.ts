import { applyEdit, type EditPlan, type MarkdownAssist } from "./editor-assist.ts";
import { MAX_DRAFT, sourcePosition } from "./editor-document.ts";
import type { NativeEditor, Tui } from "./editor-host.ts";

type TuiKeybinding = keyof Tui["TUI_KEYBINDINGS"];
/** Native actions that win over an assisted key bound to the same input, by the key they precede. */
const BEFORE_DELETE: readonly TuiKeybinding[] = [
  "tui.editor.deleteToLineEnd",
  "tui.editor.deleteToLineStart",
  "tui.editor.deleteWordBackward",
  "tui.editor.deleteWordForward",
];
const BEFORE_NEWLINE: readonly TuiKeybinding[] = [
  "tui.editor.deleteCharForward",
  "tui.editor.yank",
  "tui.editor.yankPop",
  "tui.editor.historyPrevious",
  "tui.editor.historyNext",
  "tui.editor.cursorLineStart",
  "tui.editor.cursorWordLeft",
];

// Keep Pi's precedence when several actions share a key. Only edits consume the key.
function inputKind(tui: Tui, data: string, editor: NativeEditor): string {
  const kb = tui.getKeybindings();
  const matches = (actions: readonly TuiKeybinding[]) => actions.some((action) => kb.matches(data, action));
  if (editor.jumpMode !== null || tui.isKeyRelease(data) || kb.matches(data, "tui.input.copy")) return "leave";
  if (editor.isInPaste || data.includes("\x1b[200~")) return "stay";
  if (kb.matches(data, "tui.editor.undo")) return "undo";
  if (editor.isShowingAutocomplete()) return "stay";
  if (kb.matches(data, "tui.input.tab")) return "tab";
  if (matches(BEFORE_DELETE)) return "leave";
  if (kb.matches(data, "tui.editor.deleteCharBackward") || tui.matchesKey(data, "shift+backspace")) return "backspace";
  if (kb.matches(data, "tui.editor.cursorRight")) return "right";
  if (kb.matches(data, "tui.editor.cursorWordRight") || kb.matches(data, "tui.editor.cursorLineEnd")) return "end";
  if (matches(BEFORE_NEWLINE)) return "leave";
  const { lines, cursorLine, cursorCol } = editor.state;
  if (kb.matches(data, "tui.input.newLine") || data === "\n")
    return lines[cursorLine]?.[cursorCol - 1] === "\\" ? "leave" : "newline";
  // SAFETY: the keys of TUI_KEYBINDINGS are its keybinding ids.
  if (matches(Object.keys(tui.TUI_KEYBINDINGS) as TuiKeybinding[])) return "leave";
  const printable = tui.decodeKittyPrintable(data) ?? data;
  if (/[\x00-\x1f\x7f]/.test(printable)) return "leave";
  return [...printable].length === 1 ? printable : "stay";
}

function draftAt(editor: NativeEditor): [source: string, cursor: number] {
  const { line, col } = editor.getCursor();
  return [editor.getText(), offsetOf(editor.state.lines, line, col)];
}

export function positionCursor(editor: NativeEditor, offset: number): void {
  const next = sourcePosition(editor.state.lines, offset);
  const segments = [...editor.segment(editor.state.lines[next.line] ?? "", "grapheme")];
  const containing = segments.find(
    (segment) => segment.index < next.col && segment.index + segment.segment.length > next.col,
  );
  editor.state.cursorLine = next.line;
  editor.setCursorCol(containing?.index ?? next.col);
  editor.lastAction = null;
}

function boundary(editor: NativeEditor, source: string, offset: number): boolean {
  if (!Number.isInteger(offset) || offset < 0 || offset > source.length) return false;
  const lines = source.split("\n"),
    point = sourcePosition(lines, offset);
  return ![...editor.segment(lines[point.line] ?? "", "grapheme")].some(
    (segment) => segment.index < point.col && segment.index + segment.segment.length > point.col,
  );
}

/** Apply an edit plan as one native transaction: one undo snapshot, one change event. */
function applyPlan(editor: NativeEditor, source: string, plan: EditPlan): boolean {
  if (plan.start > plan.end || !boundary(editor, source, plan.start) || !boundary(editor, source, plan.end))
    return false;
  const next = applyEdit(source, plan);
  if (next.length > MAX_DRAFT || !boundary(editor, next, plan.cursor)) return false;
  editor.cancelAutocomplete();
  if (next !== source) editor.pushUndoSnapshot();
  editor.lastAction = null;
  editor.exitHistoryBrowsing();
  if (next !== source) editor.state.lines = next.split("\n");
  positionCursor(editor, plan.cursor);
  if (next !== source) editor.onChange?.(editor.getText());
  editor.tui.requestRender();
  return true;
}

export function offsetOf(lines: readonly string[], line: number, col: number): number {
  let offset = col;
  for (let i = 0; i < line; i++) {
    const text = lines[i];
    if (text === undefined) return -1;
    offset += text.length + 1;
  }
  return offset;
}

export function handleKey(
  tui: Tui,
  editor: NativeEditor,
  data: string,
  assist: MarkdownAssist,
  input: NativeEditor["handleInput"],
): void {
  const kind = inputKind(tui, data, editor);
  if (kind === "leave" || kind === "stay" || kind === "undo") assist.clear();
  else if (assist.wants(kind)) {
    const [source, cursor] = draftAt(editor);
    const plan = assist.plan(source, cursor, kind, editor.lastWidth, tui.visibleWidth);
    if (plan && applyPlan(editor, source, plan)) return;
  }
  input.call(editor, data);
}
