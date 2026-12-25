import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { CustomEditor } from "@earendil-works/pi-coding-agent";
import { Editor } from "@earendil-works/pi-tui";
import { namedType } from "../files/types.ts";
import { patchMethods, type MethodPatch } from "../host/patch.ts";
import type { SessionScope } from "../host/scope.ts";
import { chipText, hasChip, segmentsWithChips } from "../messages/chips.ts";
import type { CompletionItem, PromptEditor } from "./editor-contract.ts";
import { takesChips } from "./paste.ts";
import type { PromptRecall } from "./recall.ts";
import type { AttachmentStore } from "./store.ts";

interface EditorChipsOptions {
  readonly scope: SessionScope;
  readonly store: AttachmentStore;
  readonly recall: PromptRecall;
  /** The chips of a text as links. */
  linked(text: string, rows: readonly string[]): readonly string[];
  changed(): void;
}

/**
 * Chips in the prompt editor: pasted files and pictures picked with `@` become labels, which the cursor treats as one
 * character and a click opens. The class is shared by every text field of Pi, also the dialogs of other extensions: only
 * the prompt's own editor takes chips.
 */
export class EditorChips {
  readonly #options: EditorChipsOptions;
  readonly #patch: MethodPatch | undefined;
  #inserting = false;
  /** What `addLine` is about to put into the editor. */
  #line: string | undefined;

  constructor(options: EditorChipsOptions) {
    this.#options = options;
    // SAFETY: these are private methods of tui.Editor; patchMethods replaces them only when they are all there.
    const prototype = Editor.prototype as unknown as PromptEditor;
    const chipsFor = (editor: PromptEditor, text: string) => this.#chipsFor(editor, text);
    const lineFor = (editor: PromptEditor) => this.#lineFor(editor);
    const insert = (write: () => void) => this.#insert(write);
    const mention = (editor: PromptEditor, item: CompletionItem) => this.#mention(editor, item);
    const isPrompt = (editor: PromptEditor): boolean => editor instanceof CustomEditor;
    const { recall, store } = options;
    this.#patch = patchMethods(
      prototype,
      { owner: "attachments", needs: ["setCursorCol", "setTextInternal"] },
      (native) => ({
        segment(text: string, mode: "grapheme" | "word") {
          const segments = native.segment.call(this, text, mode);
          return isPrompt(this) && text.includes("[") ? segmentsWithChips(segments, text, store.knows) : segments;
        },
        render(width: number) {
          const rows = native.render.call(this, width);
          return isPrompt(this) ? options.linked(this.getText(), rows) : rows;
        },
        handlePaste(text: string) {
          const line = isPrompt(this) ? lineFor(this) : undefined;
          const shown = line ?? (isPrompt(this) ? chipsFor(this, text) : undefined);
          if (shown === undefined) {
            native.handlePaste.call(this, text);
            return;
          }
          this.cancelAutocomplete?.();
          this.exitHistoryBrowsing?.();
          this.lastAction = null;
          this.pushUndoSnapshot?.();
          if (line !== undefined && this.state) this.setCursorCol(this.state.lines[this.state.cursorLine]?.length ?? 0);
          insert(() => native.insertTextAtCursorInternal.call(this, shown));
        },
        insertTextAtCursorInternal(text: string) {
          const shown = isPrompt(this) ? chipsFor(this, text) : undefined;
          insert(() => native.insertTextAtCursorInternal.call(this, shown ?? text));
        },
        insertCompletion(item: CompletionItem, prefix: string) {
          native.insertCompletion.call(this, item, prefix);
          if (isPrompt(this)) mention(this, item);
        },
        setText(text: string) {
          native.setText.call(this, isPrompt(this) ? recall.returned(text) : text);
        },
        addToHistory(text: string) {
          native.addToHistory.call(this, text);
          if (isPrompt(this)) recall.submitted(text, this.getText());
        },
        navigateHistory(direction: 1 | -1) {
          const navigate = (): void => native.navigateHistory.call(this, direction);
          if (isPrompt(this)) recall.browse(this, direction, navigate);
          else navigate();
        },
      }),
    );
  }

  /** False when Pi's editor changed, or another extension holds it: then pasted files stay paths. */
  get ready(): boolean {
    return this.#patch !== undefined;
  }

  /** Adds a line below the one the cursor is on, as one step to undo. Pi's own way in leads to the editor in use. */
  addLine(text: string): void {
    this.#line = text;
    try {
      this.#options.scope.ctx.ui.pasteToEditor(text);
    } finally {
      this.#line = undefined;
    }
  }

  dispose(): void {
    this.#patch?.undo();
  }

  get #enabled(): boolean {
    const { scope } = this.#options;
    return scope.enabled && scope.settings.get("attachments.enabled");
  }

  #lineFor({ state }: PromptEditor): string | undefined {
    const text = this.#line;
    this.#line = undefined;
    return text !== undefined && state?.lines[state.cursorLine]?.trim() ? `\n${text}` : text;
  }

  #chipsFor(editor: PromptEditor, pasted: string): string | undefined {
    if (this.#inserting || !this.#enabled) return undefined;
    const { changed, scope, store } = this.#options;
    const { line, col } = editor.getCursor();
    const row = editor.state?.lines[line] ?? "";
    const draft = editor.getText();
    const target = { cwd: scope.ctx.cwd, draft, before: row.charAt(col - 1), after: row.charAt(col) };
    const text = store.paste(pasted, target);
    if (text !== undefined) changed();
    return text;
  }

  /** What is inserted here holds chips already, or is no paste. */
  #insert(insert: () => void): void {
    this.#inserting = true;
    try {
      insert();
    } finally {
      this.#inserting = false;
    }
  }

  /**
   * An image picked from the `@` list becomes a chip like a pasted one, so the model sees the picture and not only its
   * name. Pi inserted the plain path as its own edit: one undo brings it back.
   */
  #mention(editor: PromptEditor, { trigger, value }: CompletionItem): void {
    const { changed, scope, store } = this.#options;
    const { state, removedTrigger: at } = editor;
    if (trigger !== "@" || !state || !at || at.line !== state.cursorLine) return;
    if (!this.#enabled || !scope.settings.get("attachments.mentions")) return;
    const written = value.slice(1);
    const path = written.replace(/^"(.*)"$/, "$1");
    const line = state.lines[at.line] ?? "";
    const draft = editor.getText();
    if (
      namedType(path)?.kind !== "image" ||
      !line.startsWith(written, at.col) ||
      !takesChips(draft) ||
      hasChip(written)
    )
      return;
    const file = resolve(scope.ctx.cwd, path.startsWith("~/") ? join(homedir(), path.slice(2)) : path);
    const image = store.addImage(file, draft, true);
    if (!image) return;
    editor.pushUndoSnapshot?.();
    const chip = chipText(image);
    state.lines[at.line] = line.slice(0, at.col) + chip + line.slice(at.col + written.length);
    editor.setCursorCol(state.cursorCol + chip.length - written.length);
    changed();
  }
}
