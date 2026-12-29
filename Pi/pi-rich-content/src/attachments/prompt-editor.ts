import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { CustomEditor } from "@earendil-works/pi-coding-agent";
import { Editor } from "@earendil-works/pi-tui";
import { namedType } from "../files/types.ts";
import { patchMethods, type MethodPatch } from "../host/patch.ts";
import type { SessionScope } from "../host/scope.ts";
import { chipsIn, chipText, hasChip, segmentsWithChips, type Chip } from "../messages/chips.ts";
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
  #chip: string | undefined;
  #prompt: PromptEditor | undefined;
  /** What arrived while Ctrl+G or a dialog held an older copy of the text. */
  readonly #unseen = new Set<string>();

  constructor(options: EditorChipsOptions) {
    this.#options = options;
    // SAFETY: these are private methods of tui.Editor; patchMethods replaces them only when they are all there.
    const prototype = Editor.prototype as unknown as PromptEditor;
    const chipsFor = (editor: PromptEditor, text: string) => this.#chipsFor(editor, text);
    const chipFor = (editor: PromptEditor) => this.#chipFor(editor);
    const insert = (write: () => void) => this.#insert(write);
    const mention = (editor: PromptEditor, item: CompletionItem) => this.#mention(editor, item);
    const isPrompt = (editor: PromptEditor): boolean => {
      if (!(editor instanceof CustomEditor)) return false;
      this.#prompt = editor;
      return true;
    };
    const unseen = this.#unseen;
    const restore = (editor: PromptEditor, before: string): void => {
      for (const chip of unseen) if (before.includes(chip) && !editor.getText().includes(chip)) this.addChip(chip);
    };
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
          if (!isPrompt(this)) return rows;
          unseen.clear();
          return options.linked(this.getText(), rows);
        },
        handlePaste(text: string) {
          const chip = isPrompt(this) ? chipFor(this) : undefined;
          const shown = chip ?? (isPrompt(this) ? chipsFor(this, text) : undefined);
          if (shown === undefined) {
            native.handlePaste.call(this, text);
            return;
          }
          this.cancelAutocomplete?.();
          this.exitHistoryBrowsing?.();
          this.lastAction = null;
          this.pushUndoSnapshot?.();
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
          if (!isPrompt(this)) return native.setText.call(this, text);
          const before = this.getText();
          native.setText.call(this, recall.returned(text));
          if (unseen.size) restore(this, before);
        },
        addToHistory(text: string) {
          if (!isPrompt(this)) return native.addToHistory.call(this, text);
          unseen.clear();
          native.addToHistory.call(this, recall.submitted(text, this.getText()));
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

  addChip(text: string): void {
    this.#chip = text;
    this.#unseen.add(text);
    try {
      this.#options.scope.ctx.ui.pasteToEditor(text);
    } finally {
      this.#chip = undefined;
    }
  }

  /** The number of the chip the cursor is at or right behind, of any kind or of this one. */
  atCursor(kind?: Chip["kind"]): number | undefined {
    const editor = this.#prompt;
    if (!editor) return;
    const { line, col } = editor.getCursor();
    const row = editor.state?.lines[line] ?? "";
    return chipsIn(row).findLast(
      (chip) =>
        (!kind || chip.kind === kind) &&
        chip.from <= col &&
        (chip.to >= col || (chip.to === col - 1 && row[chip.to] === " ")) &&
        this.#options.store.knows(chip),
    )?.id;
  }

  edited(): void {
    this.#prompt?.exitHistoryBrowsing?.();
    this.#options.recall.edited();
    this.#options.changed();
  }

  remove(id: number): void {
    const { scope } = this.#options;
    const editor = this.#prompt;
    const chip = chipText({ id, kind: "reply" });
    this.#unseen.delete(chip);
    const text = editor?.getText() ?? scope.ctx.ui.getEditorText();
    const lines = text.split("\n");
    const cursor = editor?.getCursor();
    let column = cursor?.col ?? 0;
    for (const [i, line] of lines.entries()) {
      let row = line;
      for (const match of chipsIn(line).reverse()) {
        if (match.kind !== "reply" || match.id !== id) continue;
        const end = match.to + Number(row[match.to] === " ");
        row = row.slice(0, match.from) + row.slice(end);
        if (i === cursor?.line) column -= Math.max(0, Math.min(column, end) - match.from);
      }
      lines[i] = row;
    }
    if (editor && cursor && editor.state) {
      editor.cancelAutocomplete?.();
      editor.lastAction = null;
      editor.pushUndoSnapshot?.();
      editor.setTextInternal(lines.join("\n"));
      editor.state.cursorLine = cursor.line;
      editor.setCursorCol(column);
    } else scope.ctx.ui.setEditorText(lines.join("\n"));
    this.edited();
  }

  dispose(): void {
    this.#patch?.undo();
  }

  get #enabled(): boolean {
    const { scope } = this.#options;
    return scope.enabled && scope.settings.get("attachments.enabled");
  }

  #chipFor(editor: PromptEditor): string | undefined {
    const chip = this.#chip;
    this.#chip = undefined;
    if (!chip) return;
    const { line, col } = editor.getCursor();
    const row = editor.state?.lines[line] ?? "";
    return (/\S/.test(row.charAt(col - 1)) ? " " : "") + chip + (/\s/.test(row.charAt(col)) ? "" : " ");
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
