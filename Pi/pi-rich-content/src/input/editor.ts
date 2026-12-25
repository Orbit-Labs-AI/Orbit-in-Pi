import type { CustomEditor } from "@earendil-works/pi-coding-agent";
import { hasMethods } from "../host/compatibility.ts";
import { patchMethods, type MethodPatch } from "../host/patch.ts";
import type { FieldOptions, NativeEditor, PromptField, Tui, VisualLayout } from "./editor-host.ts";
import { FieldKeys } from "./keys.ts";
import { FieldScreen } from "./screen.ts";
import type { FieldLayout } from "./view.ts";

const TUI_APIS = ["visibleWidth", "stripTerminalSequences", "sliceByColumn", "matchesKey"];
/** What is used of Pi's editor and not replaced. */
const EDITOR_APIS = [
  "getText",
  "segment",
  "setCursorCol",
  "cancelAutocomplete",
  "updateAutocomplete",
  "isShowingAutocomplete",
  "isInTriggerContext",
  "expandPasteMarkers",
  "pushUndoSnapshot",
  "exitHistoryBrowsing",
  "findVisualLineAt",
  "findCurrentVisualLine",
] as const;
/** The actions of Pi whose keys mean something else at an offer or in a nested item. */
const SHARED = new Set([
  "app.thinking.cycle",
  "tui.editor.cursorLineEnd",
  "tui.editor.cursorRight",
  "tui.editor.cursorWordRight",
]);

interface Field {
  readonly screen: FieldScreen;
  readonly keys: FieldKeys;
}

type Work = (keys: FieldKeys, native: () => void) => void;

interface RichInput {
  readonly ready: boolean;
  /** Everything is drawn anew: a setting or the theme changed. */
  invalidate(): void;
  /** What waited for a formula or an image is drawn anew. */
  refresh(): void;
  dispose(): void;
}

const isOurs = (layout: VisualLayout): layout is FieldLayout => layout.rows[0] !== undefined && "of" in layout.rows[0];

/**
 * Hangs the field into Pi's editor: its rows and its keys replace those of the methods below. The class serves every
 * text field of Pi, also those of other extensions, and only the prompt's own is changed.
 */
class PromptInput implements RichInput {
  readonly #tui: Tui;
  readonly #options: FieldOptions;
  readonly #prototype: object;
  readonly #patches: readonly (MethodPatch | undefined)[];
  #fields = new WeakMap<NativeEditor, Field>();
  #generation = 0;
  #round = 0;
  #active = true;

  constructor(Editor: typeof CustomEditor, tui: Tui, options: FieldOptions) {
    this.#tui = tui;
    this.#options = options;
    this.#prototype = Editor.prototype;
    const drawing = PromptInput.#hook(this, tui);
    this.#patches = [drawing, drawing && PromptInput.#hookKeys(this, Editor)];
    if (!this.ready) this.dispose();
  }

  get ready(): boolean {
    return this.#active && this.#patches.every((patch) => patch !== undefined);
  }

  invalidate(): void {
    this.#generation++;
  }

  refresh(): void {
    this.#round++;
  }

  dispose(): void {
    this.#end();
    for (const patch of this.#patches.toReversed()) patch?.undo();
  }

  static #hook(owner: PromptInput, tui: Tui): MethodPatch | undefined {
    // SAFETY: patchMethods replaces these private methods only where all of them and those in `needs` are there.
    const prototype = tui.Editor.prototype as unknown as NativeEditor;
    return patchMethods(prototype, { owner: "editor", needs: [...EDITOR_APIS] }, (native) => ({
      render(width) {
        const active = owner.#active;
        const rows = native.render.call(this, width);
        // The field gave way in the middle of its rows: Pi's editor draws the frame from the start.
        return active && !owner.#active ? native.render.call(this, width) : rows;
      },
      getVisualLayout(width) {
        return owner.#layout(this, width) ?? native.getVisualLayout.call(this, width);
      },
      layoutRows(layout, start, end, cursorRow) {
        const drawn = isOurs(layout)
          ? owner.#show(this, ({ screen }) => screen.draw(layout, [start, end, cursorRow]))
          : undefined;
        const rows = drawn ?? native.layoutRows.call(this, layout, start, end, cursorRow);
        return owner.#act(this, ({ keys, screen }) => screen.offered(rows, keys.offer.marker, keys.closing)) ?? rows;
      },
      moveToVisualLine(layout, current, target) {
        const marker = owner.#act(this, ({ keys }) => keys.offer.marker);
        const moved =
          isOurs(layout) &&
          owner.#show(this, ({ screen }) => {
            screen.moveTo(layout, current, target, marker);
            return true;
          });
        if (!moved) native.moveToVisualLine.call(this, layout, current, target);
      },
      isOnLastVisualLine() {
        const layout = this.getVisualLayout(this.lastWidth);
        if (!isOurs(layout)) return native.isOnLastVisualLine.call(this);
        return layout.rows.slice(this.findCurrentVisualLine(layout) + 1).every(({ row }) => row.under);
      },
      handleMouse(event) {
        const layout = owner.#layout(this, this.lastWidth);
        const placed = layout && owner.#show(this, ({ screen }) => screen.click(event, layout));
        return placed ? { handled: true, focus: true } : native.handleMouse.call(this, event);
      },
      renderBottomBorder(width, hidden) {
        const border = native.renderBottomBorder.call(this, width, hidden);
        return owner.#show(this, ({ screen }) => screen.bordered(border, width)) ?? border;
      },
      invalidate() {
        if (owner.#owns(this)) {
          owner.invalidate();
          owner.#options.invalidate();
        }
        native.invalidate.call(this);
      },
      addNewLine() {
        owner.#press(this, (keys, pi) => keys.newLine(pi), native.addNewLine);
      },
      handleBackspace() {
        owner.#press(this, (keys, pi) => keys.backspace(pi), native.handleBackspace);
      },
      handleTabCompletion() {
        owner.#press(this, (keys, pi) => keys.tab(pi), native.handleTabCompletion);
      },
      insertCharacter(character, skipUndoCoalescing) {
        owner.#press(
          this,
          (keys, pi) => keys.type(character, pi),
          native.insertCharacter,
          character,
          skipUndoCoalescing,
        );
      },
      insertTextAtCursorInternal(text) {
        owner.#press(this, (keys, pi) => keys.insert(text, pi), native.insertTextAtCursorInternal, text);
      },
      insertYankedText(text) {
        owner.#press(this, (keys, pi) => keys.insert(text, pi), native.insertYankedText, text);
      },
    }));
  }

  static #hookKeys(owner: PromptInput, Editor: typeof CustomEditor): MethodPatch | undefined {
    // SAFETY: as above; the field reads nothing else of this class.
    const prototype = Editor.prototype as unknown as PromptField;
    return patchMethods(prototype, { owner: "keys" }, (native) => ({
      handleInput(data) {
        const work = owner.#act(this, () => owner.#workOf(this, data));
        if (!work) native.handleInput.call(this, data);
        // Extensions come first, as in Pi.
        else if (!this.onExtensionShortcut?.(data)) owner.#press(this, work, native.handleInput, data);
      },
    }));
  }

  /** What a key does that calls no method of its own in Pi's editor, unless the user gave the key another meaning. */
  #workOf(editor: PromptField, data: string): Work | undefined {
    if (editor.isInPaste || editor.jumpMode !== null || editor.isShowingAutocomplete()) return undefined;
    const does = (action: string): boolean => editor.keybindings.matches(data, action);
    let work: Work | undefined;
    if (does("tui.editor.cursorRight")) work = (keys, pi) => keys.accept(1, pi);
    else if (does("tui.editor.cursorLineEnd") || does("tui.editor.cursorWordRight"))
      work = (keys, pi) => keys.accept(Infinity, pi);
    else if (this.#tui.matchesKey(data, "shift+tab")) work = (keys, pi) => keys.outdent(pi);
    const bound = work && Object.keys(editor.keybindings.getUserBindings()).filter((action) => !SHARED.has(action));
    return bound?.some(does) ? undefined : work;
  }

  #owns(editor: NativeEditor): boolean {
    return this.#active && this.#options.nativeEditor() && Object.getPrototypeOf(editor) === this.#prototype;
  }

  #field(editor: NativeEditor): Field {
    const known = this.#fields.get(editor);
    if (known) return known;
    const screen = new FieldScreen(editor, this.#tui, this.#options);
    const field = { screen, keys: new FieldKeys(editor, screen) };
    this.#fields.set(editor, field);
    return field;
  }

  #layout(editor: NativeEditor, width: number): FieldLayout | undefined {
    return this.#show(editor, ({ screen }) => {
      if (this.#options.rendered())
        return screen.layout(width, `${this.#generation}:${this.#options.epoch()}`, this.#round);
      screen.clear();
      return undefined;
    });
  }

  /** The work of a key is done once: by the field, or by Pi where the field leaves it, is off or fails. */
  #press<T extends unknown[]>(editor: NativeEditor, work: Work, native: (...args: T) => void, ...args: T): void {
    let called = false;
    const pi = (): void => {
      called = true;
      native.apply(editor, args);
    };
    const done = this.#act(editor, ({ keys }) => {
      work(keys, pi);
      return true;
    });
    if (!done && !called) pi();
  }

  #act<T>(editor: NativeEditor, use: (field: Field) => T): T | undefined {
    return this.#options.assists() ? this.#show(editor, use) : undefined;
  }

  /** An error here would end Pi. Instead its own editor takes over for the rest of the session, and the user is told. */
  #show<T>(editor: NativeEditor, use: (field: Field) => T): T | undefined {
    if (!this.#owns(editor)) return undefined;
    try {
      return use(this.#field(editor));
    } catch (error) {
      this.#end();
      this.#options.failed(error);
      return undefined;
    }
  }

  /** From here on every hook only calls Pi. They stay in place until the session ends, as others may hang above them. */
  #end(): void {
    this.#active = false;
    this.#fields = new WeakMap();
    this.#options.clear();
  }
}

const UNAVAILABLE: RichInput = { ready: false, invalidate() {}, refresh() {}, dispose() {} };

/** Changes how Pi's prompt editor shows a draft and what its keys do; not ready where that editor is not as expected. */
export function installRichInput(Editor: typeof CustomEditor, tui: Tui, options: FieldOptions): RichInput {
  if (!Editor?.prototype || !tui.Editor?.prototype || !hasMethods(tui, TUI_APIS)) return UNAVAILABLE;
  const input = new PromptInput(Editor, tui, options);
  return input.ready ? input : UNAVAILABLE;
}
