import type { CustomEditor } from "@earendil-works/pi-coding-agent";
import type { TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import { hasMethods } from "../host/compatibility.ts";
import { patchMethods, type MethodPatch } from "../host/patch.ts";
import { MarkdownAssist } from "./editor-assist.ts";
import type { LayoutLine, NativeEditor, RichInputOptions, Tui, VisualLayout, VisualRow } from "./editor-host.ts";
import { handleKey, offsetOf, positionCursor } from "./editor-keys.ts";
import { EditorProjection, isBlockRow } from "./editor-projection.ts";

interface EditorView {
  assist: MarkdownAssist;
  projection: EditorProjection;
}

const PATCHED = ["getVisualLayout", "layoutRows", "moveToVisualLine", "handleMouse", "invalidate"] as const;
type Patched = Pick<NativeEditor, (typeof PATCHED)[number]>;
interface RichInputHandle {
  readonly ready: boolean;
  /** Render every block again: a setting or the theme changed. */
  invalidate(): void;
  /** Render again only what was provisional: a formula or image finished. */
  refresh(): void;
  dispose(): void;
}
const TUI_APIS = [
  "visibleWidth",
  "stripTerminalSequences",
  "sliceByColumn",
  "truncateToWidth",
  "getKeybindings",
  "isKeyRelease",
  "matchesKey",
  "decodeKittyPrintable",
];
const EDITOR_APIS = [
  "render",
  "isShowingAutocomplete",
  "getText",
  "getCursor",
  "segment",
  "setCursorCol",
  "cancelAutocomplete",
  "pushUndoSnapshot",
  "exitHistoryBrowsing",
  "findVisualLineAt",
  "findCurrentVisualLine",
];
function unavailable(): RichInputHandle {
  return { ready: false, invalidate() {}, refresh() {}, dispose() {} };
}

/** The CustomEditor prototype still inherits every native method, so no other extension owns these hooks. */
function patchable(prototype: NativeEditor, native: NativeEditor): boolean {
  return (
    Object.isExtensible(prototype) &&
    hasMethods(native, PATCHED) &&
    !PATCHED.some((name) => Object.hasOwn(prototype, name) || prototype[name] !== native[name]) &&
    hasMethods(native, EDITOR_APIS)
  );
}

class RichInput implements RichInputHandle {
  readonly #tui: Tui;
  readonly #options: RichInputOptions;
  readonly #prototype: NativeEditor;
  readonly #native: NativeEditor;
  readonly #original: Patched;
  readonly #inputPatch: MethodPatch | undefined;
  readonly #wrappers: Patched;
  readonly #wrappedInput: NativeEditor["handleInput"];
  #views = new WeakMap<NativeEditor, EditorView>();
  #disposed = false;
  /** A new generation renders every block again, a new repaint only the provisional ones. */
  #generation = 0;
  #repaint = 0;
  #active = false;

  constructor(tui: Tui, options: RichInputOptions, prototype: NativeEditor, native: NativeEditor) {
    this.#tui = tui;
    this.#options = options;
    this.#prototype = prototype;
    this.#native = native;
    this.#original = {
      getVisualLayout: prototype.getVisualLayout,
      layoutRows: prototype.layoutRows,
      moveToVisualLine: prototype.moveToVisualLine,
      handleMouse: prototype.handleMouse,
      invalidate: prototype.invalidate,
    };
    const { inputPatch, wrappers } = RichInput.#hooks(this, native);
    this.#inputPatch = inputPatch;
    this.#wrappedInput = native.handleInput;
    this.#wrappers = wrappers;
    if (!inputPatch) return;
    // Shadow inherited methods on CustomEditor only. Removing a shadow must restore inheritance.
    for (const name of PATCHED)
      Object.defineProperty(prototype, name, { value: wrappers[name], writable: true, configurable: true });
  }

  static #hooks(owner: RichInput, native: NativeEditor) {
    // CustomEditor handles app shortcuts before it calls Editor.handleInput.
    const inputPatch = patchMethods(native, { owner: "editor" }, (original) => ({
      handleInput(data) {
        owner.#handleInput(this, data, original.handleInput);
      },
    }));
    const wrappers: Patched = {
      getVisualLayout(this: NativeEditor, width) {
        return owner.#layout(this, width);
      },
      layoutRows(this: NativeEditor, shown, start, end, cursorRow) {
        return owner.#layoutRows(this, shown, [start, end, cursorRow]);
      },
      moveToVisualLine(this: NativeEditor, shown, current, target) {
        owner.#moveToVisualLine(this, shown, current, target);
      },
      handleMouse(this: NativeEditor, event) {
        return owner.#blockClick(this, event) ?? owner.#original.handleMouse.call(this, event);
      },
      invalidate(this: NativeEditor) {
        owner.#invalidateEditor(this);
      },
    };
    return { inputPatch, wrappers };
  }

  get ready(): boolean {
    return (
      !!this.#inputPatch &&
      !this.#disposed &&
      this.#native.handleInput === this.#wrappedInput &&
      PATCHED.every((name) => this.#prototype[name] === this.#wrappers[name])
    );
  }

  invalidate(): void {
    this.#generation++;
  }

  refresh(): void {
    this.#repaint++;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#clear();
    this.#views = new WeakMap();
    this.#inputPatch?.undo();
    for (const name of PATCHED)
      if (this.#prototype[name] === this.#wrappers[name]) Reflect.deleteProperty(this.#prototype, name);
  }

  #view(editor: NativeEditor): EditorView {
    let value = this.#views.get(editor);
    if (!value) {
      value = { assist: new MarkdownAssist(), projection: new EditorProjection(this.#tui, this.#options) };
      this.#views.set(editor, value);
    }
    return value;
  }

  #ownsEditor(editor: NativeEditor): boolean {
    return (
      Object.getPrototypeOf(editor) === this.#prototype &&
      editor.render === this.#native.render &&
      Array.isArray(editor.state?.lines) &&
      editor.pastes instanceof Map
    );
  }

  #eligible(editor: NativeEditor): boolean {
    return this.ready && this.#options.enabled() && this.#options.nativeEditor() && this.#ownsEditor(editor);
  }

  #clear(view?: EditorView): void {
    view?.projection.clear();
    if (!this.#active) return;
    this.#active = false;
    this.#options.clear();
  }

  #layout(editor: NativeEditor, width: number): VisualLayout {
    // A separate custom/overlay editor must not clear the main editor's pixels.
    if (!this.#ownsEditor(editor)) return this.#original.getVisualLayout.call(editor, width);
    const view = this.#view(editor);
    if (!this.#eligible(editor)) {
      this.#clear(view);
      return this.#original.getVisualLayout.call(editor, width);
    }
    // Pi wraps a wide grapheme at width 1 without end: lay out at two columns and cut the rows.
    const native = this.#original.getVisualLayout.call(editor, Math.max(2, width));
    const layout = view.projection.layout(native, width, editor.state, this.#generation, this.#repaint);
    this.#active ||= view.projection.active;
    return layout;
  }

  /** Pi places the cursor by its source column; on a rendered block it follows the last row. */
  #layoutRows(
    editor: NativeEditor,
    layout: VisualLayout,
    [start, end, cursorRow]: [number, number, number],
  ): LayoutLine[] {
    const lines = this.#original.layoutRows.call(editor, layout, start, end, cursorRow);
    const row = layout.rows[cursorRow],
      line = lines[cursorRow - start];
    if (!row || !line?.hasCursor) return lines;
    if ("narrow" in row) Object.assign(line, { text: "", cursorPos: 0 });
    else if (isBlockRow(row)) line.cursorPos = line.text.length;
    if (
      !("narrow" in row) &&
      this.#views.get(editor)?.assist.active &&
      this.#eligible(editor) &&
      this.#options.assist() &&
      line.cursorPos === line.text.length &&
      editor.state.cursorCol === layout.lines.at(-1)?.length &&
      row.logicalLine === layout.lines.length - 1 &&
      cursorRow === layout.rows.length - 1
    ) {
      const hint = this.#views.get(editor)?.assist.hint(editor.getText());
      if (hint && this.#tui.visibleWidth(line.text + hint.text) <= editor.lastWidth) {
        line.text += hint.text;
        if (hint.before) line.cursorPos = line.text.length;
      }
    }
    return lines;
  }

  #handleInput(editor: NativeEditor, data: string, input: NativeEditor["handleInput"]): void {
    if (!this.#eligible(editor) || !this.#options.assist()) {
      this.#views.get(editor)?.assist.clear();
      input.call(editor, data);
      return;
    }
    handleKey(this.#tui, editor, data, this.#view(editor).assist, input);
  }

  #moveToVisualLine(editor: NativeEditor, layout: VisualLayout, current: number, target: number): void {
    const row = layout.rows[target],
      previous = layout.rows[current];
    if (!row || !previous || (!isBlockRow(row) && !isBlockRow(previous))) {
      this.#original.moveToVisualLine.call(editor, layout, current, target);
      return;
    }
    if (isBlockRow(row))
      positionCursor(editor, target > current ? row.block.start : Math.max(row.block.start, row.block.end - 1));
    else this.#leaveBlock(editor, { previous, row, next: layout.rows[target + 1] });
  }

  /** Leaving a rendered block uses terminal columns, never hidden delimiter
   * lengths. Within source-only rows native sticky/paste navigation wins. */
  #leaveBlock(editor: NativeEditor, move: { previous: VisualRow; row: VisualRow; next: VisualRow | undefined }): void {
    const tui = this.#tui,
      { previous, row, next } = move;
    const columns = editor.preferredVisualCol ?? tui.visibleWidth(previous.text);
    const line = editor.state.lines[row.logicalLine];
    if (line === undefined) return;
    const chunk = line.slice(row.startCol, row.startCol + row.length);
    let cells = 0,
      col = row.startCol;
    for (const segment of editor.segment(chunk, "grapheme")) {
      const width = tui.visibleWidth(segment.segment);
      if (cells + width > columns) break;
      cells += width;
      col += segment.segment.length;
    }
    if (next?.logicalLine === row.logicalLine && col >= next.startCol) {
      col = [...editor.segment(line.slice(0, col), "grapheme")].at(-1)?.index ?? col;
    }
    positionCursor(editor, offsetOf(editor.state.lines, row.logicalLine, col));
    if (cells < columns) editor.preferredVisualCol = columns;
  }

  #blockClick(editor: NativeEditor, event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type !== "click" || event.button !== "left" || event.y <= 0 || event.y > editor.renderedVisibleLineCount)
      return undefined;
    this.#views.get(editor)?.assist.clear();
    const row = this.#layout(editor, editor.lastWidth).rows[editor.scrollOffset + event.y - 1];
    if (!isBlockRow(row)) return undefined;
    editor.cancelAutocomplete();
    positionCursor(editor, row.block.start);
    editor.exitHistoryBrowsing();
    return { handled: true, focus: true };
  }

  #invalidateEditor(editor: NativeEditor): void {
    if (!this.#disposed && this.#eligible(editor)) {
      this.#generation++;
      this.#options.invalidate();
    }
    this.#original.invalidate.call(editor);
  }
}

export function installRichInput(
  Editor: typeof CustomEditor,
  tui: Tui,
  _version: string,
  options: RichInputOptions,
): RichInputHandle {
  if (!Editor?.prototype || !tui.Editor?.prototype || !hasMethods(tui, TUI_APIS) || !tui.TUI_KEYBINDINGS)
    return unavailable();
  // SAFETY: CustomEditor inherits from tui.Editor; every method on NativeEditor is verified via patchable() before patching.
  const prototype = Editor.prototype as unknown as NativeEditor;
  // SAFETY: tui.Editor.prototype exposes the internal editor methods patchable() verifies before wrapping.
  const native = tui.Editor.prototype as unknown as NativeEditor;
  if (!patchable(prototype, native)) return unavailable();
  const input = new RichInput(tui, options, prototype, native);
  return input.ready ? input : unavailable();
}
