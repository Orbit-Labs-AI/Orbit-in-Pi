import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { stripVTControlCharacters as strip } from "node:util";
import { Screen } from "../../../../scripts/pi/testkit/screen.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { createDraftPreview } from "../../src/input/draft.ts";
import { installAdapter } from "../../src/markdown/adapter.ts";
import { typesetCells } from "../../src/pictures/math-typeset.mjs";
import { parseDraft } from "../../src/pictures/references.ts";
import { tui, sdk, sdkFile, piVersion, plainTheme, styledTheme } from "../support/host.mjs";
const themes = await import(sdkFile("modes/interactive/theme/theme.js").href);

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const text = (lines) => lines.map(strip).join("\n");
const placeholder = "\u{10eeee}";

for (const [source, expected] of [
  ["/tmp/screenshot.png", ["/tmp/screenshot.png"]],
  ['"/tmp/my picture.png"', ["/tmp/my picture.png"]],
  ["'/tmp/my picture.png'", ["/tmp/my picture.png"]],
  ["/tmp/my\\ picture.png", ["/tmp/my picture.png"]],
  ["/tmp/my picture.png", ["/tmp/my picture.png"]],
  ["@./diagram.jpeg", ["@./diagram.jpeg"]], // As written: Pi's tools and file search take a leading @ as part of the name.
  ["~/Downloads/image.webp", [join(homedir(), "Downloads/image.webp")]],
  ["file:///tmp/image%20one.png", ["file:///tmp/image%20one.png"]],
  ["a.png b.gif", ["a.png", "b.gif"]],
  ["Look at ![uploaded](./diagram.png)", ["./diagram.png"]],
  ["![one][pic]\n\n[pic]: ./one.png", ["./one.png"]],
  ["`/tmp/private.png`", []],
  ["**`before\n./private.png\nafter`**", []],
  ["[*`before\n./private.png\nafter`*](https://example.invalid)", []],
  ["```sh\n/tmp/private.png\n```", []],
  ['<img src="/tmp/private.png">', []],
  ["![remote](https://example.invalid/a.png)", []],
  ["![network](file://server/image.png)", []],
  ["![embedded](data:image/png;base64,abc)", []],
  ["//server/image.png", []],
  ["There is a picture.png", []],
  ['"/tmp/unfinished.png', []],
  ["![incomplete](./private.png", []],
  ["$$\n./private.png\n$$", []],
  ["\\[\n./private.png\n\\]", []],
])
  test(`draft image syntax: ${JSON.stringify(source)}`, () => {
    const snapshot = source;
    const parsed = parseDraft(source);
    assert.deepEqual(parsed.images, expected);
    assert.equal(source, snapshot);
    if (expected.length) assert.doesNotMatch(parsed.markdown, /\/tmp\/|\.\/diagram\.png/);
  });

test("draft parsing is bounded and retains literal Markdown/code/math source outside image labels", () => {
  const source = "# Heading\n\n**bold** and $x_i$\n\n$$\\frac{1}{2}$$\n\n```latex\n\\alpha\n```";
  assert.equal(parseDraft(source).markdown, source);
  assert.deepEqual(parseDraft("a".repeat(16_385)), { markdown: "", images: [], limited: true });
  assert.equal(parseDraft(Array.from({ length: 12 }, (_, i) => `./${i}.png`).join("\n")).images.length, 4);
  assert.deepEqual(parseDraft("`hello\n/tmp/secret.png\nworld`").images, []);
});

class Terminal {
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

function preview(t, { host, cwd = tmpdir(), kitty = false } = {}) {
  const oldCaps = tui.getCapabilities(),
    oldCells = tui.getCellDimensions();
  const environment = Object.fromEntries(["TMUX", "TERM", "TERM_PROGRAM"].map((key) => [key, process.env[key]]));
  delete process.env.TMUX;
  process.env.TERM = "xterm-256color";
  process.env.TERM_PROGRAM = "ghostty";
  t.after(() => {
    for (const [key, value] of Object.entries(environment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  tui.setCapabilities({ images: kitty ? "kitty" : null, trueColor: true, hyperlinks: false });
  tui.setCellDimensions({ widthPx: 8, heightPx: 16 });
  sdk.initTheme("dark", false);
  const terminal = host?.terminal ?? new Terminal();
  host ??= { terminal, mode: "regular", requestRender() {} };
  let source = "",
    enabled = true,
    showImages = true,
    renders = 0,
    cleared = 0,
    confirmations = 0;
  const requests = [];
  const adapter = installAdapter(tui, piVersion, {
    enabled: () => true,
    images: () => kitty,
    placeholders: () => kitty,
    foreground: () => "#eeeeee",
    math: (request) => typesetCells({ ...request, ...request.cells }),
    draftMath: (request) => {
      requests.push(request);
      return typesetCells({ ...request, ...request.cells });
    },
    sequence: (value) => terminal.write(value),
    warn: () => assert.fail("Unexpected fallback"),
  });
  adapter.attachTerminal(terminal);
  const ui = {
    getEditorText: () => source,
    get theme() {
      return themes.getThemeByName("dark");
    },
    confirm: async () => {
      confirmations++;
      return true;
    },
  };
  const draft = createDraftPreview(tui, {
    ui,
    host,
    cwd,
    enabled: () => enabled,
    showImages: () => showImages,
    markdownTheme: () => styledTheme,
    useDraft: (component) => adapter.useDraft(component),
    renderImage: (source, _width, rows) => [...Array(rows).fill("▀▀"), `picture of ${source}`],
    clearMath: () => adapter.clearDraft(),
    clearVisuals: () => cleared++,
    approveKey: () => "Ctrl+Alt+I",
    requestRender: () => {
      renders++;
      host.requestRender();
    },
  });
  t.after(() => {
    draft.dispose();
    adapter.dispose();
    tui.setCapabilities(oldCaps);
    tui.setCellDimensions(oldCells);
  });
  return {
    draft,
    adapter,
    terminal,
    requests,
    ui,
    set source(value) {
      source = value;
    },
    get source() {
      return source;
    },
    set enabled(value) {
      enabled = value;
    },
    set showImages(value) {
      showImages = value;
    },
    get renders() {
      return renders;
    },
    get confirmations() {
      return confirmations;
    },
    get cleared() {
      return cleared;
    },
  };
}

test("live draft formats completed syntax, preserves source and never owns input/focus", (t) => {
  const fixture = preview(t);
  const { draft } = fixture;
  assert.deepEqual(draft.render(80), []);
  fixture.source = "## Heading\n\n**bold** and $x_i$";
  const rendered = draft.render(80);
  assert.match(text(rendered), /Heading/);
  assert.doesNotMatch(text(rendered), /## Heading|\*\*bold\*\*/);
  assert.match(rendered.join(""), /\x1b\[1m/);
  assert.equal(fixture.source, "## Heading\n\n**bold** and $x_i$");
  assert.equal(draft.handleInput, undefined);
  assert.equal(draft.focused, undefined);
  fixture.source = "## Next";
  assert.match(text(draft.render(80)), /Next/);
  assert.doesNotMatch(text(draft.render(80)), /Heading/);
  fixture.source = "";
  assert.deepEqual(draft.render(80), []);
  for (const source of ["/model", "/rich set input.dock off", "!pwd"]) {
    fixture.source = source;
    assert.deepEqual(draft.render(80), []);
  }
  fixture.source = "Hello";
  fixture.enabled = false;
  assert.deepEqual(draft.render(80), []);
  assert.equal(fixture.source, "Hello");
});

test("closed draft math uses isolated graphics; incomplete/code formulas do not typeset", (t) => {
  const fixture = preview(t, { kitty: true });
  const { draft, adapter } = fixture;
  const transcript = new tui.Markdown("Answer $a_i$", 0, 0, plainTheme);
  assert.ok(transcript.render(80).join("").includes(placeholder));
  const retained = adapter.mathStatus();
  fixture.source = "Formula $x_i";
  draft.render(80);
  assert.equal(fixture.requests.length, 0);
  fixture.source += "$";
  assert.ok(draft.render(80).join("").includes(placeholder));
  assert.ok(fixture.requests.length > 0);
  assert.deepEqual(adapter.mathStatus(), retained, "draft images do not consume transcript placements");
  const before = fixture.requests.length;
  fixture.source = "```latex\n$$x_i$$\n```";
  draft.render(80);
  assert.equal(fixture.requests.length, before);
  fixture.source = "";
  draft.render(80);
  assert.deepEqual(adapter.mathStatus(), retained, "clearing draft must not delete transcript images");
  assert.ok(transcript.render(80).join("").includes(placeholder));
});

test("local PNG paths become bounded image cards, external files need consent, removal cleans up", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "rich-draft-ui-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cwd = join(root, "cwd");
  await mkdir(cwd);
  const internal = join(cwd, "inside.png"),
    external = join(root, "outside.png");
  await writeFile(internal, Buffer.from(PNG, "base64"));
  await writeFile(external, Buffer.from(PNG, "base64"));
  const fixture = preview(t, { cwd });
  const picture = `picture of data:image/png;base64,${PNG}`;
  fixture.source = pathToFileURL(internal).href;
  let lines = fixture.draft.render(80);
  for (let i = 0; i < 150 && !text(lines).includes(picture); i++) {
    await pause(20);
    lines = fixture.draft.render(80);
  }
  assert.ok(text(lines).includes(picture), text(lines));
  assert.equal(lines.filter((line) => line === "▀▀").length, 5);
  assert.ok(lines.length <= 14);
  assert.doesNotMatch(text(lines), /file:\/\/|rich-draft-ui-/);
  assert.equal(fixture.confirmations, 0);
  fixture.source = external;
  lines = fixture.draft.render(80);
  for (let i = 0; i < 150 && !text(lines).includes("Ctrl+Alt+I"); i++) {
    await pause(20);
    lines = fixture.draft.render(80);
  }
  assert.match(text(lines), /Ctrl\+Alt\+I/);
  assert.ok(!text(lines).includes("picture of"));
  await fixture.draft.approveImages();
  assert.equal(fixture.confirmations, 1);
  for (let i = 0; i < 150 && !text(lines).includes(picture); i++) {
    await pause(20);
    lines = fixture.draft.render(80);
  }
  assert.ok(text(lines).includes(picture), text(lines));
  const before = fixture.cleared;
  fixture.showImages = false;
  assert.ok(!text(fixture.draft.render(80)).includes("picture of"));
  assert.equal(fixture.cleared, before + 1, "whoever drew them can let them go");
  assert.equal(fixture.source, external);
  fixture.source = "";
  assert.deepEqual(fixture.draft.render(80), []);
});

test("ordinary draft edits retain transcript layout/highlighting caches", (t) => {
  const fixture = preview(t);
  let highlights = 0;
  const transcript = new tui.Markdown("```js\nconst x = 1;\n```", 0, 0, {
    ...plainTheme,
    highlightCode: (code) => {
      highlights++;
      return [code];
    },
  });
  transcript.render(80);
  const baseline = highlights;
  for (let i = 0; i < 30; i++) {
    fixture.source = `Draft ${i}`;
    fixture.draft.render(80);
    transcript.render(80);
  }
  assert.equal(highlights, baseline, "draft-only invalidation cannot scale with conversation length");
});

test(
  "on a phone, Enter reads the paths before agreeing to preview images outside the project",
  { timeout: 10_000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "rich-draft-consent-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const cwd = join(root, "project");
    await mkdir(cwd);
    const names = ["spring.png", "summer.png", "autumn.png", "winter.png"];
    for (const file of names) await writeFile(join(root, file), Buffer.from(PNG, "base64"));
    const fixture = preview(t, { cwd });
    const screen = new Screen(t, { columns: 40, rows: 10 });
    fixture.ui.custom = screen.ui.custom;
    const tty = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
    Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
    t.after(() => (tty ? Object.defineProperty(process.stdout, "isTTY", tty) : delete process.stdout.isTTY));
    fixture.source = names.map((file) => "../" + file).join("\n");
    await until(
      () => text(fixture.draft.render(80)).match(/Ctrl\+Alt\+I/g)?.length === names.length,
      "all four previews need consent",
    );
    const approval = fixture.draft.approveImages();
    await until(() => fixture.confirmations || screen.text.includes("Allow local"), "the question");
    assert.match(screen.text, /Enter read on/);
    const pages = [screen.text];
    for (let page = 0; page < 10 && !screen.text.includes("Enter Yes"); page++) {
      screen.press("enter");
      pages.push(screen.text);
    }
    assert.match(screen.text, /Enter Yes/);
    for (const name of names)
      assert.ok(
        pages.some((page) => page.replace(/\s/g, "").includes(name)),
        name,
      );
    fixture.source = "";
    fixture.draft.render(80);
    await approval;
    assert.doesNotMatch(screen.text, /Allow local|Enter Yes/);
  },
);

for (const stacked of piVersion !== "1.3.0" ? ["none", "below", "above"] : ["none"]) {
  test(`clearing the draft cancels real Pi consent with another dialog ${stacked}`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "rich-draft-dialog-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    await mkdir(join(root, "cwd"));
    await writeFile(join(root, "image.png"), Buffer.from(PNG, "base64"));
    const terminal = new Terminal();
    const host = new tui.TuiMainScreen(terminal, false, tmpdir());
    const fixture = preview(t, { cwd: join(root, "cwd"), host });
    const { InteractiveMode } = await import(sdkFile("modes/interactive/interactive-mode.js").href);
    const mode = Object.create(InteractiveMode.prototype);
    Object.assign(mode, {
      ui: host,
      editor: new tui.Input(),
      editorContainer: new tui.Container(),
      extensionDialogs: [],
      programStatus: { setBlocked() {} },
      disposeActiveSelector() {},
    });
    mode.editor.setValue("Unsent draft");
    const otherController = new AbortController();
    t.after(() => otherController.abort());
    let otherPromise, otherDialog;
    const openOther = () => {
      otherPromise = mode.showExtensionConfirm("Other extension", "Unrelated consent", {
        signal: otherController.signal,
      });
      otherDialog = mode.editorContainer.children[0];
    };
    if (stacked === "below") openOther();
    fixture.ui.confirm = (title, message, options) => mode.showExtensionConfirm(title, message, options);
    fixture.source = "../image.png";
    for (let i = 0; i < 150 && !text(fixture.draft.render(80)).includes("Ctrl+Alt+I"); i++) await pause(20);
    const approval = fixture.draft.approveImages();
    await pause(0);
    const consent = mode.editorContainer.children[0];
    assert.ok(consent && consent !== mode.editor && consent !== otherDialog, "real Pi consent is visible");
    if (stacked === "above") openOther();
    fixture.source = "";
    fixture.draft.render(80);
    await approval;
    assert.ok(!mode.editorContainer.children.includes(consent));
    if (stacked !== "none") {
      assert.deepEqual(mode.editorContainer.children, [otherDialog], "other consent remains visible");
      assert.equal(host.getFocusedComponent(), otherDialog);
      assert.equal(mode.extensionDialogs.length, 1, "only the cancelled draft consent is removed");
      otherController.abort();
      assert.equal(await otherPromise, false, "the unrelated dialog still settles independently");
    }
    assert.deepEqual(mode.editorContainer.children, [mode.editor]);
    assert.equal(mode.editor.focused, true);
    assert.equal(mode.editor.getValue(), "Unsent draft");
  });
}

for (const fullscreen of [false, true])
  test(`native editing stays intact beside preview in ${fullscreen ? "fullscreen" : "regular"} TUI`, async (t) => {
    const terminal = new Terminal();
    const host = fullscreen
      ? new tui.TuiAltScreen(terminal, false, tmpdir())
      : new tui.TuiMainScreen(terminal, false, tmpdir());
    const fixture = preview(t, { host });
    const editor = new tui.Editor(host, {
      borderColor: (value) => value,
      selectList: {
        selectedPrefix: (value) => value,
        selectedText: (value) => value,
        description: (value) => value,
        scrollInfo: (value) => value,
        noMatch: (value) => value,
      },
    });
    fixture.ui.getEditorText = () => editor.getExpandedText();
    const container = new tui.Container();
    container.addChild(fixture.draft);
    container.addChild(editor);
    if (fullscreen) host.setLayoutRoot(container);
    else host.addChild(container);
    host.setFocus(editor);
    t.after(() => host.stop());
    host.start();
    terminal.input("**hello**");
    await pause(30);
    assert.match(strip(terminal.writes.join("")), /Live draft/, "native input automatically redraws the draft dock");
    host.renderNow(true);
    assert.equal(editor.getText(), "**hello**");
    assert.match(text(fixture.draft.render(80)), /hello/);
    assert.ok(editor.render(80).join("").includes(tui.CURSOR_MARKER), "native IME marker is preserved");
    editor.handleInput("\x1b[200~" + "multi-line paste\n".repeat(20) + "\x1b[201~");
    assert.match(editor.getExpandedText(), /multi-line paste/);
    fixture.draft.render(80);
    let submitted;
    editor.onSubmit = (value) => {
      submitted = value;
    };
    const expanded = editor.getExpandedText().trim();
    editor.handleInput("\r");
    assert.equal(submitted, expanded, "preview leaves native paste expansion and submit exactly intact");
    assert.deepEqual(fixture.draft.render(80), []);
    editor.addToHistory("history **entry**");
    editor.handleInput("\x1b[A");
    assert.match(fixture.ui.getEditorText(), /history/);
    for (const columns of [1, 8, 18, 40, 80]) {
      terminal.columns = columns;
      terminal.rows = 20;
      host.invalidate();
      const lines = fixture.draft.render(columns);
      assert.ok(lines.length <= 7);
      assert.ok(lines.every((line) => tui.visibleWidth(line) <= columns));
    }
  });
