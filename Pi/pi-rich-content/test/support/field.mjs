import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { createDraftPreview } from "../../src/input/draft.ts";
import { installRichInput } from "../../src/input/editor.ts";
import { installAdapter } from "../../src/markdown/adapter.ts";
import { typesetCells } from "../../src/pictures/math-typeset.mjs";
import { piVersion, sdk, sdkFile, styledTheme, tui } from "./host.mjs";

/** The keys of the tests as a terminal sends them. */
const KEYS = {
  Up: "\x1b[A",
  Down: "\x1b[B",
  Right: "\x1b[C",
  Left: "\x1b[D",
  Home: "\x01",
  End: "\x05",
  Tab: "\t",
  "Shift+Tab": "\x1b[Z",
  Newline: "\n",
  Enter: "\r",
  "Alt+Enter": "\x1b\r",
  Backspace: "\x7f",
  Undo: "\x1f",
};

/** What the plugin replaces on Pi's classes. */
export const methods = () =>
  [tui.Editor.prototype, sdk.CustomEditor.prototype].map((prototype) =>
    Object.fromEntries(
      Object.getOwnPropertyNames(prototype).map((name) => [
        name,
        Object.getOwnPropertyDescriptor(prototype, name).value,
      ]),
    ),
  );

export const { KeybindingsManager } = await import(sdkFile("core/keybindings.js").href);
const themes = await import(sdkFile("modes/interactive/theme/theme.js").href);
export const editorTheme = {
  borderColor: (text) => text,
  selectList: Object.fromEntries(
    ["selectedPrefix", "selectedText", "description", "scrollInfo", "noMatch"].map((key) => [key, (text) => text]),
  ),
};
export const text = (rows) => rows.map(tui.stripTerminalSequences).join("\n");
export class Terminal {
  columns = 80;
  rows = 40;
  writes = [];
  kittyProtocolActive = false;
  start(input, resize) {
    this.input = input;
    this.resize = resize;
  }
  stop() {}
  async drainInput() {}
  write(value) {
    this.writes.push(value);
  }
  moveBy() {}
  hideCursor() {}
  showCursor() {}
  clearLine() {}
  clearFromCursor() {}
  clearScreen() {}
  setTitle() {}
  setProgress() {}
  setProgramStatus() {}
}
/** Pi's prompt editor with the plugin's input field, formulas and draft images, and no terminal behind it. */
export function fixture(t, { kitty = false, cwd = tmpdir(), host, failures } = {}) {
  const caps = tui.getCapabilities(),
    cells = tui.getCellDimensions();
  tui.setCapabilities({ images: kitty ? "kitty" : null, trueColor: true, hyperlinks: true });
  tui.setCellDimensions({ widthPx: 8, heightPx: 16 });
  sdk.initTheme("dark", false);
  const terminal = host?.terminal ?? new Terminal();
  host ??= { terminal, mode: "regular", requestRender() {} };
  let rendered = true,
    assist = true,
    nativeEditor = true,
    dock = false,
    imageRows = ["ANSI preview"],
    showImages = false;
  let preview, rich;
  /** The formulas and diagrams the field asked for. */
  const renders = [];
  const measured = { count: 0 };
  const counting = {
    ...tui,
    visibleWidth(value) {
      measured.count++;
      return tui.visibleWidth(value);
    },
  };
  const editor = new sdk.CustomEditor(host, editorTheme, new KeybindingsManager());
  editor.focused = true;
  const adapter = installAdapter(tui, piVersion, {
    enabled: () => true,
    images: () => kitty,
    placeholders: () => kitty,
    foreground: () => "#eeeeee",
    math: (request) => typesetCells({ ...request, ...request.cells }),
    draftMath: (request) => typesetCells({ ...request, ...request.cells }),
    warn: () => assert.fail("Unexpected Markdown fallback"),
  });
  adapter.attachTerminal(terminal);
  const native = methods();
  rich = installRichInput(sdk.CustomEditor, counting, {
    rendered: () => rendered,
    assists: () => assist,
    nativeEditor: () => nativeEditor,
    sourceKey: () => "⌃⇧S",
    theme: () => ({ ...styledTheme, mark: (value) => `\x1b[90m${value}\x1b[39m` }),
    epoch: () => adapter.epoch(),
    changed: () => preview?.sync(),
    retain: (rows) => adapter.retainInput(rows),
    picture: (source, width) => {
      renders.push(source);
      return adapter.renderInput(() => preview.picture(source, width));
    },
    image: (path, width) => adapter.renderInput(() => preview.image(path, width)),
    clear: () => adapter.clearInput(),
    invalidate: () => preview?.invalidate(),
    failed(error) {
      if (!failures) throw error;
      failures.push(error);
    },
  });
  assert.equal(rich.ready, true);
  preview = createDraftPreview(tui, {
    host,
    cwd,
    ui: {
      getEditorText: () => editor.getExpandedText(),
      get theme() {
        return themes.getThemeByName("dark");
      },
      confirm: async () => false,
    },
    enabled: () => rendered || dock,
    dock: () => dock,
    showImages: () => showImages,
    markdownTheme: () => styledTheme,
    useDraft: (value) => adapter.useDraft(value),
    useInput: (value) => adapter.useInput(value),
    renderImage: (_source, _width, rows) => [...Array(rows).fill("▀▀"), ...imageRows],
    clearMath: () => adapter.clearDraft(),
    requestRender: () => {
      preview.invalidate();
      rich.refresh();
      host.requestRender();
    },
  });
  t.after(() => {
    rich.dispose();
    preview.dispose();
    adapter.dispose();
    assert.deepEqual(methods(), native, "Pi's editor is as it was");
    tui.setCapabilities(caps);
    tui.setCellDimensions(cells);
  });
  return {
    editor,
    measured,
    /** The rows between the borders as one reads them. */
    shown: (width = 80) =>
      editor
        .render(width)
        .slice(1, -1)
        .map((row) => tui.stripTerminalSequences(row).trimEnd()),
    border: (width = 80) => tui.stripTerminalSequences(editor.render(width).at(-1)),
    press(...keys) {
      for (const key of keys) editor.handleInput(KEYS[key] ?? key);
    },
    /** Types a text key by key, as Pi's input buffer delivers it. */
    type(value) {
      for (const key of value) editor.handleInput(key);
    },
    place(line, col) {
      editor.state.cursorLine = line;
      editor.setCursorCol(col);
    },
    preview,
    rich,
    adapter,
    terminal,
    renders,
    set rendered(value) {
      rendered = value;
    },
    set assist(value) {
      assist = value;
    },
    set nativeEditor(value) {
      nativeEditor = value;
      rich.invalidate();
    },
    set dock(value) {
      dock = value;
    },
    /** What ends the picture of an image. */
    set imageRows(value) {
      imageRows = value;
      rich.refresh();
    },
    set showImages(value) {
      showImages = value;
      preview.invalidate();
      rich.invalidate();
    },
  };
}
