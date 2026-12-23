import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createDraftPreview } from "../../src/input/draft.ts";
import { editorBlocks } from "../../src/input/editor-document.ts";
import { installRichInput } from "../../src/input/editor.ts";
import { installAdapter } from "../../src/markdown/adapter.ts";
import { typesetCells } from "../../src/pictures/math-worker.mjs";
import { sdk, sdkFile, tui, piVersion, styledTheme, plainTheme } from "../support/host.mjs";
const { KeybindingsManager } = await import(sdkFile("core/keybindings.js").href);
const themes = await import(sdkFile("modes/interactive/theme/theme.js").href);
const editorTheme = {
  borderColor: (text) => text,
  selectList: Object.fromEntries(
    ["selectedPrefix", "selectedText", "description", "scrollInfo", "noMatch"].map((key) => [key, (text) => text]),
  ),
};
const text = (rows) => rows.map(tui.stripTerminalSequences).join("\n");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const placeholder = "\u{10eeee}";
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
function fixture(t, { kitty = false, cwd = tmpdir(), host } = {}) {
  const caps = tui.getCapabilities(),
    cells = tui.getCellDimensions();
  tui.setCapabilities({ images: kitty ? "kitty" : null, trueColor: true, hyperlinks: true });
  tui.setCellDimensions({ widthPx: 8, heightPx: 16 });
  sdk.initTheme("dark", false);
  const terminal = host?.terminal ?? new Terminal();
  host ??= { terminal, mode: "regular", requestRender() {} };
  let enabled = true,
    assist = true,
    nativeEditor = true,
    dock = false,
    showImages = false;
  let preview, rich;
  const renders = [];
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
  const oldLayout = sdk.CustomEditor.prototype.getVisualLayout,
    oldInput = tui.Editor.prototype.handleInput;
  rich = installRichInput(sdk.CustomEditor, tui, piVersion, {
    enabled: () => enabled,
    assist: () => assist,
    nativeEditor: () => nativeEditor,
    epoch: () => adapter.epoch(),
    changed: () => preview?.sync(),
    retain: (rows) => adapter.retainInput(rows),
    render: (source, width) => {
      renders.push(source);
      return adapter.renderInput(() => preview.renderInput(source, width));
    },
    clear: () => adapter.clearInput(),
    invalidate: () => preview?.invalidate(),
  });
  assert.equal(rich.ready, true);
  preview = createDraftPreview(tui, {
    protocol: () => tui.getCapabilities().images,
    host,
    cwd,
    ui: {
      getEditorText: () => editor.getExpandedText(),
      get theme() {
        return themes.getThemeByName("dark");
      },
      confirm: async () => false,
    },
    enabled: () => enabled || dock,
    dock: () => dock,
    showImages: () => showImages,
    markdownTheme: () => styledTheme,
    useDraft: (value) => adapter.useDraft(value),
    useInput: (value) => adapter.useInput(value),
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
    assert.equal(sdk.CustomEditor.prototype.getVisualLayout, oldLayout);
    assert.equal(tui.Editor.prototype.handleInput, oldInput);
    tui.setCapabilities(caps);
    tui.setCellDimensions(cells);
  });
  return {
    editor,
    preview,
    rich,
    adapter,
    terminal,
    renders,
    set enabled(value) {
      enabled = value;
      rich.invalidate();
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
    set showImages(value) {
      showImages = value;
      preview.invalidate();
      rich.invalidate();
    },
  };
}

test("block spans cover source exactly, including whitespace, definitions, incomplete fences and multiline math", () => {
  const source = "[id]: ./x.png\n\n## Title\n\n- one\n- two\n\n$$\n\\frac{a}{b}\n\n+c\n$$\n\nPlain tail";
  const blocks = editorBlocks(source);
  assert.ok(blocks);
  assert.equal(blocks[0].first, 0);
  assert.equal(blocks.at(-1).last, source.split("\n").length - 1);
  for (const [index, block] of blocks.entries()) {
    assert.equal(block.source, source.slice(block.start, block.end));
    if (index) assert.equal(block.first, blocks[index - 1].last + 1);
  }
  assert.ok(blocks.some((block) => block.source.includes("\\frac") && block.source.endsWith("$$") && block.renderable));
  assert.equal(editorBlocks("```js\n**literal**").at(-1).renderable, false);
  assert.equal(editorBlocks("$$\nx_i\n\nunfinished").at(-1).renderable, false);
  assert.equal(editorBlocks("plain text")[0].renderable, false);
  assert.equal(editorBlocks("/model\n**literal**"), undefined);
  assert.equal(editorBlocks("x".repeat(16_385)), undefined);
  assert.equal(editorBlocks("# H\n".repeat(128).trimEnd()).length, 128);
  assert.equal(editorBlocks("# H\n".repeat(128)), undefined, "a final literal span also counts toward the cap");
});

test("default rich input renders completed syntax without a draft above it; cursor entry reveals source", (t) => {
  const { editor, preview } = fixture(t);
  editor.setText("**Synthetic bold**");
  assert.deepEqual(preview.render(80), [], "dock remains disabled");
  let rows = editor.render(80);
  assert.match(text(rows), /Synthetic bold/);
  assert.doesNotMatch(text(rows), /\*\*/);
  assert.match(rows.join(""), /\x1b\[1m/);
  assert.equal(rows.join("").split(tui.CURSOR_MARKER).length - 1, 1);
  assert.equal(editor.getText(), "**Synthetic bold**");
  editor.handleInput("\x1b[D");
  assert.match(text(editor.render(80)), /\*\*Synthetic bold\*\*/);
  editor.handleInput("\x05");
  assert.doesNotMatch(text(editor.render(80)), /\*\*/);
  editor.handleMouse({ type: "click", button: "left", x: 5, y: 1, width: 80, height: 3 });
  assert.equal(editor.getCursor().col, 0);
  assert.match(text(editor.render(80)), /\*\*Synthetic bold\*\*/);
});

for (const source of [
  "## Heading",
  "- one\n- two",
  "> quoted **words**",
  "| A | B |\n| - | - |\n| x | y |",
  "```js\nconst x = 1;\n```",
  "$$\n\\frac{a}{b}\n$$",
])
  test(`in-field block rendering and source reveal: ${JSON.stringify(source)}`, (t) => {
    const { editor } = fixture(t);
    editor.setText(source);
    const rows = editor.render(60);
    assert.equal(editor.getText(), source);
    assert.ok(rows.every((row) => tui.visibleWidth(row) <= 60));
    assert.equal(rows.join("").split(tui.CURSOR_MARKER).length - 1, 1);
    editor.handleInput("\x1b[D");
    assert.equal(editor.getText(), source);
    const revealed = text(editor.render(60));
    if (source.includes("\\frac")) assert.match(revealed, /\\frac/);
    else assert.ok(revealed.includes(source.split("\n").at(-1)));
  });

test("reference links and image definitions remain source-backed and resolve across block boundaries", (t) => {
  const { editor } = fixture(t);
  const source = "[Guide][ref]\n\n![one][pic]\n\n[ref]: https://example.invalid/guide\n[pic]: ./my-picture.png";
  editor.setText(source);
  const rendered = text(editor.render(80));
  assert.doesNotMatch(rendered, /\[Guide\]\[ref\]|!\[one\]\[pic\]/);
  assert.match(rendered, /Guide/);
  assert.equal(rendered.match(/Image · my-picture.png/g)?.length, 1, "one compact label, not a duplicated caption");
  assert.equal(editor.getText(), source);
  assert.match(rendered, /\[pic\]: \.\/my-picture.png/, "definition lines themselves remain editable source");
});

test("multiple in-field formula blocks retain independent pixels while dock/transcript layouts remain valid", (t) => {
  const f = fixture(t, { kitty: true });
  const answer = new tui.Markdown("Answer $z_i$", 0, 0, plainTheme);
  answer.render(80);
  const baseline = f.adapter.mathStatus();
  f.editor.setText("$x_i$\n\n$$\\frac{a}{b}$$\n\nTail");
  let rows = f.editor.render(80);
  assert.ok(rows.join("").split(placeholder).length > 2);
  assert.deepEqual(f.adapter.mathStatus(), baseline);
  f.dock = true;
  f.preview.render(80);
  assert.equal(f.editor.render(80).join(""), rows.join(""), "dock rendering cannot invalidate input placements");
  f.rich.invalidate();
  rows = f.editor.render(80);
  assert.ok(rows.join("").includes(placeholder));
  f.editor.handleInput("!");
  f.editor.render(80);
  assert.deepEqual(f.adapter.mathStatus(), baseline);
  assert.ok(answer.render(80).join("").includes(placeholder));
});

test("input math admission is bounded across all blocks, independently of the optional dock", async (t) => {
  const f = fixture(t, { kitty: true });
  f.editor.setText(Array.from({ length: 40 }, (_, index) => `$x_{${index}}$`).join("\n\n") + "\n\nTail");
  f.editor.render(80);
  await Promise.resolve();
  const uploads = () => f.terminal.writes.join("").match(/\x1b_Ga=T,/g)?.length ?? 0;
  assert.equal(uploads(), 32, "one document-wide input allowance, not one per block");
  f.dock = true;
  f.preview.render(80);
  await Promise.resolve();
  assert.equal(uploads(), 64, "the dock has its own admissions and placements");
  assert.equal(f.adapter.mathStatus().images, 0, "transcript budget is untouched");
});

test("vertical entry and mouse hits on any formula row reveal its complete source without trapping navigation", (t) => {
  const { editor } = fixture(t);
  const source = "Before\n\n$$\n\\frac{a}{b}\n$$\n\nAfter";
  editor.setText(source);
  editor.render(80);
  editor.handleInput("\x1b[A");
  editor.render(80);
  editor.handleInput("\x1b[A");
  editor.render(80);
  assert.ok(editor.getCursor().line >= 2 && editor.getCursor().line <= 4);
  assert.match(text(editor.render(80)), /\\frac/);
  editor.setText(source);
  const rows = editor.render(80);
  const fractionRow = rows.findIndex(
    (row, index) => index > 0 && index < rows.length - 1 && tui.stripTerminalSequences(row).includes("───"),
  );
  assert.ok(fractionRow > 0);
  editor.handleMouse({ type: "click", button: "left", x: 35, y: fractionRow, width: 80, height: rows.length });
  assert.equal(editor.getCursor().line, 2);
  assert.match(text(editor.render(80)), /\\frac/);
  assert.equal(editor.getText(), source);
});

test("plain text keeps exact native click coordinates and Unicode source navigation", (t) => {
  const { editor } = fixture(t);
  editor.setText("Plain 界😀 words");
  editor.render(80);
  editor.handleMouse({ type: "click", button: "left", x: 8, y: 1, width: 80, height: 3 });
  assert.equal(editor.getCursor().col, 7, "click chooses the emoji grapheme, not a surrogate interior");
  editor.handleInput("\x1b[C");
  assert.equal(editor.getCursor().col, 9);
  assert.equal(editor.getText(), "Plain 界😀 words");
});

test("a closing bracket and list prefix are only pixels until accepted", (t) => {
  const { editor } = fixture(t);
  const changed = [];
  editor.onChange = (s) => changed.push(s);
  for (const key of "ask (abc") editor.handleInput(key);
  assert.match(text(editor.render(60)), /ask \(abc\)/);
  assert.equal(editor.getText(), "ask (abc");
  assert.equal(editor.getExpandedText(), "ask (abc");
  assert.ok(changed.every((s) => !s.includes(")")));
  editor.handleInput(")");
  assert.equal(editor.getText(), "ask (abc)");
  editor.setText("- first");
  editor.handleInput("\n");
  assert.equal(editor.getText(), "- first\n");
  assert.match(text(editor.render(60)), /\n- /);
  editor.handleInput("x");
  assert.equal(editor.getText(), "- first\n- x");
  editor.handleInput("\x1f");
  assert.equal(editor.getText(), "- first\n");
});

test("input formulas keep their pixels across a sequence of resizes without another key", (t) => {
  const { editor } = fixture(t, { kitty: true });
  const source = Array.from({ length: 20 }, (_, i) => "$a_{" + i + "}$").join(" ");
  editor.setText(source);
  for (const width of [100, 120, 150, 135, 160]) {
    const rows = editor.render(width);
    assert.equal(rows.join("").match(/\u{10eeee}\p{M}*(?:\u{10eeee}\p{M}*)*/gu)?.length, 20, "width " + width);
    assert.equal(editor.getText(), source);
  }
});

test("list/newline and pairing assistance use single native undo transactions; Enter still submits exact source", (t) => {
  const { editor } = fixture(t);
  editor.setText("- [x] first");
  editor.handleInput("\n");
  assert.equal(editor.getText(), "- [x] first\n");
  assert.match(text(editor.render(80)), /- \[ \] /);
  editor.handleInput("\x1f");
  assert.equal(editor.getText(), "- [x] first");
  editor.setText("");
  editor.handleInput("(");
  assert.equal(editor.getText(), "(");
  assert.ok(text(editor.render(80)).includes("()"));
  assert.equal(editor.getCursor().col, 1);
  editor.handleInput("\x7f");
  assert.equal(editor.getText(), "");
  editor.handleInput("\x1f");
  assert.equal(editor.getText(), "(");
  editor.setText("");
  for (const key of "**bold**") editor.handleInput(key);
  assert.equal(editor.getText(), "**bold**");
  assert.doesNotMatch(text(editor.render(80)), /\*\*/);
  let submitted;
  editor.onSubmit = (value) => {
    submitted = value;
  };
  editor.handleInput("\r");
  assert.equal(submitted, "**bold**");
  assert.equal(editor.getText(), "");
});

/** Ordinary prompts of every kind that a pairing assistant is tempted to change. */
const PROMPTS = [
  // Shell
  "echo $HOME please",
  "why is $PATH empty",
  "set $env:FOO and $1",
  "use $(date) here",
  "echo ${HOME}/bin",
  "kill -9 $$ now",
  "find all *.ts files",
  "rename *_test.go to *_spec.go",
  "cd ~/foo && ls *.md",
  "glob: src/**/*.ts",
  'if [[ -f "$x" ]]; then echo "a (b"; fi',
  "awk '{print $1}' file | sort -u",
  "find . \\( -name a -o -name b \\) -exec rm {} \\;",
  "sed 's/\\(a\\)/\\1/' f",
  "case $x in a) echo 1;; esac",
  'for f in *; do echo "$f"; done',
  "arr=(1 2 3); echo ${arr[0]} $((1+2))",
  "run `date` and ``a`b``",
  "cat <<EOF > out.txt\n$USER (me)\nEOF",
  "- run echo $HOME\n- kill $$\n- done",
  // Code
  "def f(*args, **kwargs):\n    return {k: v for k, v in x.items()}",
  "2 ** 3 and 2*3*4",
  "*ptr = &x; **pp",
  "the _private field",
  "__init__ and __main__",
  "snake_case_name _x_ y_",
  "a * b and c*d",
  "if (a) { b(c[0]) } else { d }",
  '{"a": [1, 2], "b": {"c": null}}',
  '{\n  "a": [1, 2],\n  "b": {"c": 1}\n}',
  "const f = (a, b) => ({ [a]: b });",
  'jQuery: $("#id").on("click", () => {})',
  "PHP: $user->name . $arr['k']",
  "Rust: fn f<'a>(x: &'a [u8]) -> Option<(u8, u8)> { None }",
  "Go: func (s *Server) Run(ctx context.Context) error {",
  "SQL: SELECT COUNT(*) FROM t WHERE a IN (1, 2)",
  "regex ^(a|b)+$ or \\(x\\) or [^)]",
  "call foo(bar) and [x]",
  "(call foo(bar) and baz[0])",
  "unexpected token (",
  "missing ) before {",
  "for (;;) { *p++ = *q++; }",
  "the range [0, 1) or (0, 1]",
  'a[href^="x"] { color: red }',
  // Markdown
  "**bold** and *it* and _em_ and ~~old~~",
  "***both***",
  "[link](https://example.test/a_b) and ![pic](a.png)",
  "- one\n- two\n- three",
  "* a\n* b",
  "+ a\n+ b",
  "1. a\n2. b\n3. c",
  "1) a\n2) b",
  "- [ ] task\n- [x] done",
  "- a\n  - b\n  - c\n- d",
  "> quote\n> more\n\nafter",
  "- a\n\nNext",
  "# Title\n\nText",
  "| a | b |\n|---|---|\n| (x) | [y] |",
  "```js\nconst a = [1, (2)];\nfoo()\n```\nthen",
  "- a\n```\nb\n```",
  "see [1] and [^2]",
  "- a\n---\nc",
  "the ` key",
  "`code` (`x`) and `a(b`",
  // LaTeX
  "$\\frac{a}{b}$",
  "$x_{i}^{2} + y_1$",
  "$$\\begin{pmatrix} a & b \\\\[2pt] c & d \\end{pmatrix}$$",
  "\\(a \\cdot b\\) and \\[c\\]",
  "$f: [0,1) \\to \\mathbb{R}$",
  "$\\left( \\frac{1}{2} \\right]$",
  "$\\{x \\mid x > 0\\}$",
  "$$\n\\int_0^1 f(x)\\,dx\n$$",
  // Chinese
  "看看$x$的值",
  "(你好) 世界",
  "看看(见图)的结果",
  "（全角）「引号」【括号】",
  "用`代码`看看",
  "**重点**：说明（a）",
  "价格是$5，数量(3)",
  "- 第一\n- 第二",
  "1. 一\n2. 二",
  "😀(😀)👍🏽 ok",
  // Prices and smileys
  "it costs $5 or $10",
  "price ($20)",
  "$5-$10",
  "US$3.50 (net)",
  "a $ b",
  "it failed :(",
  "sad :-( and :((",
  "(: hi",
  ";) ok",
  ":[ hmm",
  "¯\\_(ツ)_/¯",
  "(╯°□°)╯︵ ┻━┻",
  ">:( no",
  "<3 ^_^ *_*",
];

test("what is typed key by key is what is sent, whatever the prompt", (t) => {
  const { editor } = fixture(t);
  let sent;
  editor.onSubmit = (value) => {
    sent = value;
  };
  for (const prompt of PROMPTS) {
    // As Pi's input buffer delivers it: one UTF-16 unit at a time, and Shift+Enter or Ctrl+J for a line break.
    for (let index = 0; index < prompt.length; index++) editor.handleInput(prompt[index]);
    assert.equal(editor.getExpandedText(), prompt, "what a queued follow-up or another extension reads");
    editor.handleInput("\r");
    assert.equal(sent, prompt);
  }
});

test("a bracket nobody typed goes with a paste, an undo, a move, a click, a history search or a completion", async (t) => {
  const { editor } = fixture(t);
  let sent;
  editor.onSubmit = (value) => {
    sent = value;
  };
  const type = (keys) => {
    for (const key of keys) editor.handleInput(key);
  };
  const paste = (value) => editor.handleInput("\x1b[200~" + value + "\x1b[201~");
  const send = () => {
    editor.handleInput("\r");
    return sent;
  };
  type("(see ");
  assert.ok(text(editor.render(80)).includes("(see )"));
  paste("https://example.test/(a)");
  type(") now");
  assert.equal(send(), "(see https://example.test/(a)) now");
  type("(see ");
  paste("a");
  assert.equal(send(), "(see a");
  type("(");
  editor.handleInput("你好");
  type(")");
  assert.equal(send(), "(你好)", "a batch of an input method");
  type("see (ab cd");
  editor.handleInput("\x1f");
  assert.equal(editor.getText(), "see (ab", "undo takes back a word");
  type("e)");
  assert.equal(send(), "see (abe)");
  type("see (ab");
  editor.handleInput("\x1f");
  assert.equal(send(), "see", "the native editor undoes a whole run of typing");
  for (const [name, key, left] of [
    ["Left", "\x1b[D", "see (ab"],
    ["Home", "\x01", "see (ab"],
    ["Ctrl+W", "\x17", "see ("],
    ["Ctrl+K", "\x0b", "see (ab"],
    ["Right", "\x1b[C", "see (ab)"],
    ["End", "\x05", "see (ab)"],
  ]) {
    type("see (ab");
    editor.handleInput(key);
    assert.equal(editor.getText(), left, name);
    assert.equal(send(), left, name);
  }
  editor.addToHistory("Earlier");
  type("see (ab");
  editor.handleInput("\x01");
  editor.handleInput("\x1b[A");
  assert.equal(editor.getText(), "Earlier");
  editor.handleInput("\x1b[B");
  assert.equal(editor.getText(), "see (ab");
  editor.setText("");
  type("see (ab");
  editor.render(80);
  editor.handleMouse({ type: "click", button: "left", x: 1, y: 1, width: 80, height: 3 });
  assert.equal(editor.getText(), "see (ab");
  assert.equal(editor.getCursor().col, 1);
  editor.setText("");
  editor.setAutocompleteProvider({
    triggerCharacters: ["@"],
    getSuggestions: async (rows, line, col) =>
      /@\S*$/.test(rows[line].slice(0, col))
        ? {
            items: [{ value: "@src/main.ts", label: "src/main.ts", trigger: "@" }],
            prefix: /@\S*$/.exec(rows[line].slice(0, col))[0],
          }
        : null,
    applyCompletion: (rows, line, col, item, prefix) => ({
      cursorLine: line,
      cursorCol: col - prefix.length + item.value.length,
      lines: rows.with(line, rows[line].slice(0, col - prefix.length) + item.value + rows[line].slice(col)),
    }),
  });
  type("(see @");
  await wait(40);
  assert.equal(editor.isShowingAutocomplete(), true);
  editor.handleInput("\t");
  type(")");
  assert.equal(send(), "(see src/main.ts)");
});

test("unambiguous Tab completion of LaTeX renders after typing over its brace", (t) => {
  const { editor } = fixture(t);
  for (const key of "$\\sq") editor.handleInput(key);
  editor.handleInput("\t");
  assert.equal(editor.getText(), "$\\sqrt{}");
  editor.handleInput("x");
  editor.handleInput("}");
  editor.handleInput("$");
  assert.equal(editor.getText(), "$\\sqrt{x}$");
  assert.doesNotMatch(text(editor.render(80)), /\\sqrt|\$/);
  editor.handleInput("\x1b[D");
  assert.match(text(editor.render(80)), /\\sqrt/);
});

test("native history browsing restores the saved unsent draft after traversing rendered blocks", (t) => {
  const { editor } = fixture(t);
  const original = "Unsent draft",
    recalled = "Before\n\n**bold**\n\nAfter";
  editor.addToHistory(recalled);
  editor.setText(original);
  editor.handleInput("\x01");
  editor.render(80);
  editor.handleInput("\x1b[A");
  assert.equal(editor.getText(), recalled);
  for (let step = 0; step < 20 && editor.getText() !== original; step++) {
    editor.render(80);
    editor.handleInput("\x1b[B");
  }
  assert.equal(editor.getText(), original);
});

test("an open completion list keeps rendered blocks and their pixels; custom overlay rendering never deletes them", async (t) => {
  const f = fixture(t, { kitty: true });
  f.editor.setText("$x_i$");
  f.editor.render(80);
  await Promise.resolve();
  const uploads = () => f.terminal.writes.join("").match(/\x1b_Ga=T,/g)?.length ?? 0;
  const first = uploads();
  assert.ok(first > 0);
  class Overlay extends sdk.CustomEditor {}
  const overlay = new Overlay({ terminal: f.terminal, requestRender() {} }, editorTheme, new KeybindingsManager());
  overlay.setText("Unrelated overlay");
  const beforeOverlay = f.terminal.writes.length;
  overlay.render(80);
  assert.equal(f.terminal.writes.length, beforeOverlay, "overlay cannot clear main input images");
  const rows = f.editor.render(80);
  f.editor.isShowingAutocomplete = () => true;
  assert.deepEqual(f.editor.render(80), rows, "the list opens below the field, whose blocks stay rendered");
  f.editor.isShowingAutocomplete = () => false;
  f.editor.render(80);
  await Promise.resolve();
  assert.equal(f.terminal.writes.length, beforeOverlay, "nothing is deleted or sent again");
  assert.equal(uploads(), first);
});

test("same-column cell-geometry changes cannot reuse input rows after another component clears graphics", async (t) => {
  const f = fixture(t, { kitty: true });
  f.editor.setText("$x_i$");
  f.editor.render(80);
  await Promise.resolve();
  const uploads = () => f.terminal.writes.join("").match(/\x1b_Ga=T,/g)?.length ?? 0;
  const first = uploads();
  assert.ok(first > 0);
  tui.setCellDimensions({ widthPx: 10, heightPx: 20 });
  new tui.Markdown("Reply", 0, 0, plainTheme).render(80);
  assert.match(f.terminal.writes.join(""), /\x1b_Ga=d,d=I/);
  f.editor.render(80);
  await Promise.resolve();
  assert.ok(uploads() > first, "unchanged source/cursor/column count still needs newly scaled placements");
});

test("a key renders only the block it changes, and formulas the field still shows keep their pixels", async (t) => {
  const f = fixture(t, { kitty: true });
  f.editor.setText("## Title\n\n$x_i$ and **bold**\n\n- one\n- two\n\nTail");
  f.editor.render(80);
  await Promise.resolve();
  assert.equal(f.renders.length, 3, "three blocks have markup");
  const uploads = () => f.terminal.writes.join("").match(/\x1b_Ga=T,/g)?.length ?? 0;
  assert.equal(uploads(), 1);
  f.renders.length = 0;
  f.terminal.writes.length = 0;
  for (const key of " is typed here") {
    f.editor.handleInput(key);
    f.editor.render(80);
  }
  assert.deepEqual(f.renders, [], "typing in the last paragraph renders no other block");
  for (let step = 0; step < 12; step++) {
    f.editor.handleInput("\x1b[A");
    f.editor.render(80);
  }
  for (let step = 0; step < 12; step++) {
    f.editor.handleInput("\x1b[B");
    f.editor.render(80);
  }
  await Promise.resolve();
  assert.ok(
    f.renders.length <= 3,
    "a block is rendered again at most once, for the row that leaves the cursor a column",
  );
  assert.deepEqual(f.terminal.writes, [], "moving through the draft neither deletes nor sends a formula image");
  f.editor.setText("No formula");
  f.editor.render(80);
  await Promise.resolve();
  assert.match(f.terminal.writes.join(""), /\x1b_Ga=d,d=I/, "the image goes once no block shows it");
});

test("a prompt past the size rich input renders costs what the native editor costs", (t) => {
  const f = fixture(t);
  const lines = Array.from({ length: 1000 }, (_, index) => `Line ${index} with **markup** and some more words`);
  f.editor.setText(lines.join("\n"));
  assert.match(text(f.editor.render(80)), /\*\*markup\*\*/);
  let joined = 0;
  const getText = f.editor.getText;
  f.editor.getText = function () {
    joined++;
    return getText.call(this);
  };
  for (let step = 0; step < 20; step++) {
    f.editor.handleInput("\x1b[A");
    f.editor.render(80);
  }
  assert.equal(joined, 0, "moving the cursor never joins the text");
  assert.deepEqual(f.renders, []);
});

test("chips and paste markers stay text inside rendered blocks", (t) => {
  const f = fixture(t);
  f.editor.setText("Compare [Image #1] with **the formula** $x^2$\n\nTail");
  const shown = text(f.editor.render(80));
  assert.match(shown, /Compare \[Image #1\] with the formula x²/);
  assert.equal(f.editor.getText(), "Compare [Image #1] with **the formula** $x^2$\n\nTail");
});

test("@ completion inserts the plain path, continues inside a folder and undoes, with other blocks rendered", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "rich-input-at-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const f = fixture(t, { cwd });
  // The list Pi's own provider answers with: values keep the `@` that opened it and name it as their trigger.
  const files = { "@": ["@src/"], "@src/": ["@src/main.ts"] };
  f.editor.setAutocompleteProvider({
    triggerCharacters: ["@"],
    async getSuggestions(rows, line, col) {
      const prefix = /@\S*$/.exec(rows[line].slice(0, col))?.[0];
      const items = files[prefix]?.map((value) => ({ value, label: value.slice(1), trigger: "@" }));
      return items ? { items, prefix } : null;
    },
    applyCompletion(rows, line, col, item, prefix) {
      const next = [...rows],
        end = item.value.endsWith("/") ? "" : " ";
      next[line] = rows[line].slice(0, col - prefix.length) + item.value + end + rows[line].slice(col);
      return { lines: next, cursorLine: line, cursorCol: col - prefix.length + item.value.length + end.length };
    },
  });
  f.editor.setText("**Fix** this\n\nSee ");
  f.editor.render(80);
  f.editor.handleInput("@");
  await wait(40);
  assert.equal(f.editor.isShowingAutocomplete(), true);
  assert.doesNotMatch(text(f.editor.render(80)), /\*\*/, "the block above stays rendered while the list is open");
  f.editor.handleInput("\t");
  assert.equal(f.editor.getText(), "**Fix** this\n\nSee src/", "the @ only opened the search");
  f.editor.handleInput("\t");
  await wait(40);
  if (f.editor.isShowingAutocomplete()) f.editor.handleInput("\t");
  assert.equal(f.editor.getText(), "**Fix** this\n\nSee src/main.ts ", "the search continued inside the folder");
  f.editor.handleInput("\x1f");
  assert.equal(f.editor.getText(), "**Fix** this\n\nSee src/");
});

test("native keybinding remaps/conflicts take precedence over printable pairing and list assistance", (t) => {
  const previous = tui.getKeybindings(),
    nativeInput = tui.Editor.prototype.handleInput;
  t.after(() => tui.setKeybindings(previous));
  const { editor } = fixture(t);
  tui.setKeybindings(
    new tui.KeybindingsManager(tui.TUI_KEYBINDINGS, {
      "tui.editor.cursorLeft": ["("],
      "tui.input.newLine": ["ctrl+j"],
      "tui.editor.undo": ["ctrl+j"],
    }),
  );
  editor.setText("- item");
  editor.handleInput("(");
  assert.equal(editor.getText(), "- item");
  assert.equal(editor.getCursor().col, 5);
  editor.setText("");
  editor.handleInput("- item");
  editor.handleInput("\n");
  assert.equal(editor.getText(), "", "native undo wins its newline-key conflict");
  tui.setKeybindings(new tui.KeybindingsManager(tui.TUI_KEYBINDINGS, { "tui.input.newLine": ["ctrl+enter"] }));
  editor.setText("- item");
  editor.handleInput("\x1b[13;5u");
  assert.equal(editor.getText(), "- item\n");
  assert.match(text(editor.render(80)), /\n- /);
  // The TUI filters releases before normal dispatch. Direct API calls must
  // still match the native editor, which decodes this packet as a literal.
  const release = "\x1b[40;1:3u";
  editor.setText("");
  nativeInput.call(editor, release);
  const nativeRelease = editor.getText();
  editor.setText("");
  editor.handleInput(release);
  assert.equal(editor.getText(), nativeRelease, "release packets follow native handling without paired edits");
});

test("unsupported/private override shapes fail closed; later owners and retained wrappers survive disposal", (t) => {
  const oldInput = tui.Editor.prototype.handleInput;
  const options = {
    enabled: () => true,
    assist: () => true,
    nativeEditor: () => true,
    epoch: () => 0,
    changed() {},
    render: () => ({ lines: [], provisional: false }),
    retain() {},
    clear() {},
    invalidate() {},
  };
  for (const name of ["Editor", "getKeybindings", "sliceByColumn"]) {
    assert.equal(installRichInput(sdk.CustomEditor, { ...tui, [name]: undefined }, "1.5.0", options).ready, false);
    assert.equal(tui.Editor.prototype.handleInput, oldInput, "failed probes must not install input hooks");
  }
  class ConflictingEditor extends sdk.CustomEditor {
    getVisualLayout(width) {
      return super.getVisualLayout(width);
    }
  }
  assert.equal(installRichInput(ConflictingEditor, tui, "9.9.9", options).ready, false);
  const f = fixture(t);
  assert.equal(installRichInput(sdk.CustomEditor, tui, piVersion, options).ready, false, "no duplicate layout owner");
  const heldLayout = sdk.CustomEditor.prototype.getVisualLayout,
    heldInput = tui.Editor.prototype.handleInput;
  const laterLayout = function (width) {
    return heldLayout.call(this, width);
  };
  const laterInput = function (data) {
    return heldInput.call(this, data);
  };
  try {
    sdk.CustomEditor.prototype.getVisualLayout = laterLayout;
    tui.Editor.prototype.handleInput = laterInput;
    assert.equal(f.rich.ready, false, "status/resources must observe a later competing owner");
    f.editor.setText("**literal**");
    assert.match(text(f.editor.render(80)), /\*\*literal\*\*/);
    f.rich.dispose();
    assert.equal(sdk.CustomEditor.prototype.getVisualLayout, laterLayout);
    assert.equal(tui.Editor.prototype.handleInput, laterInput);
    f.editor.setText("");
    f.editor.handleInput("(");
    assert.equal(f.editor.getText(), "(");
    f.editor.setText("**literal**");
    assert.match(text(f.editor.render(80)), /\*\*literal\*\*/);
  } finally {
    Reflect.deleteProperty(sdk.CustomEditor.prototype, "getVisualLayout");
    tui.Editor.prototype.handleInput = oldInput;
  }
});

test("rich input accepts future, development and unknown version labels with compatible APIs", async () => {
  const { HOST_VERSION_LABELS } = await import("../support/host-versions.mjs");
  const original = tui.Editor.prototype.handleInput;
  for (const version of [...HOST_VERSION_LABELS, "", "unknown"]) {
    const rich = installRichInput(sdk.CustomEditor, tui, version, {
      enabled: () => true,
      assist: () => true,
      nativeEditor: () => true,
      epoch: () => 0,
      changed() {},
      render: () => ({ lines: [], provisional: false }),
      retain() {},
      clear() {},
      invalidate() {},
    });
    try {
      assert.equal(rich.ready, true, version);
      const editor = new sdk.CustomEditor(
        { terminal: new Terminal(), requestRender() {} },
        editorTheme,
        new KeybindingsManager(),
      );
      editor.handleInput("(");
      assert.equal(editor.getText(), "(");
      assert.ok(text(editor.render(80)).includes("()"), "the suggestion is visible");
    } finally {
      rich.dispose();
    }
    assert.equal(tui.Editor.prototype.handleInput, original);
  }
});

test("native paste payloads survive assisted edits, undo and exact submission without assistance inside paste batches", (t) => {
  const { editor } = fixture(t);
  editor.handleInput("\x1b[200~" + "**literal paste**\n".repeat(25) + "\x1b[201~");
  const original = editor.getExpandedText(),
    marker = editor.getText();
  assert.match(marker, /\[paste #/);
  editor.handleInput("\n");
  editor.handleInput("(");
  editor.handleInput(")");
  assert.equal(editor.getExpandedText(), original + "\n()");
  editor.handleInput("\x1f");
  assert.equal(editor.getExpandedText(), original + "\n");
  editor.handleInput("\x1f");
  assert.equal(editor.getExpandedText(), original);
  assert.equal(editor.getText(), marker);
  let submitted;
  editor.onSubmit = (value) => {
    submitted = value;
  };
  editor.handleInput("\r");
  assert.equal(submitted, original.trim());
  editor.handleInput("\x1b[200~");
  editor.handleInput("(");
  editor.handleInput("你好");
  editor.handleInput("\x1b[201~");
  assert.equal(editor.getExpandedText(), "(你好");
});

test("custom editors, native autocomplete, app/extension shortcuts, source mode and assist-off are respected", (t) => {
  const f = fixture(t),
    { editor } = f;
  f.assist = false;
  editor.handleInput("(");
  assert.equal(editor.getText(), "(");
  editor.setText("**bold**");
  assert.doesNotMatch(text(editor.render(80)), /\*\*/);
  f.enabled = false;
  assert.match(text(editor.render(80)), /\*\*/);
  f.enabled = true;
  f.assist = true;
  f.nativeEditor = false;
  assert.match(text(editor.render(80)), /\*\*/);
  editor.setText("");
  editor.handleInput("(");
  assert.equal(editor.getText(), "(");
  f.nativeEditor = true;
  class ExistingEditor extends sdk.CustomEditor {}
  const custom = new ExistingEditor(
    { terminal: new Terminal(), requestRender() {} },
    editorTheme,
    new KeybindingsManager(),
  );
  custom.handleInput("(");
  assert.equal(custom.getText(), "(");
  custom.setText("**custom**");
  assert.match(text(custom.render(80)), /\*\*/);
  editor.setText("**bold**");
  editor.isShowingAutocomplete = () => true;
  assert.doesNotMatch(text(editor.render(80)), /\*\*/);
  editor.setText("");
  editor.handleInput("(");
  assert.equal(editor.getText(), "(");
  editor.isShowingAutocomplete = () => false;
  editor.setText("");
  editor.onExtensionShortcut = (value) => value === "(";
  editor.handleInput("(");
  assert.equal(editor.getText(), "");
  editor.onExtensionShortcut = undefined;
  let pasted = 0;
  editor.onPasteImage = () => {
    pasted++;
  };
  editor.handleInput("\x16");
  assert.equal(pasted, 1);
});

test("tiny widths, CJK/emoji, padding, resize and blurred focus preserve one bounded native cursor", (t) => {
  const { editor } = fixture(t);
  for (const source of ["**你好😀**", "$$\\frac{a}{b}$$", "/synthetic/" + "long/".repeat(25) + "图.png"]) {
    editor.setText(source);
    for (const padding of [0, 1, 3])
      for (const width of [1, 2, 3, 8, 20, 80]) {
        editor.setPaddingX(padding);
        const rows = editor.render(width);
        assert.ok(
          rows.every((row) => tui.visibleWidth(row) <= width),
          `width=${width}, padding=${padding}`,
        );
        assert.equal(rows.join("").split(tui.CURSOR_MARKER).length - 1, 1);
        assert.equal(editor.getText(), source);
      }
  }
  editor.focused = false;
  assert.ok(!editor.render(80).join("").includes(tui.CURSOR_MARKER));
});

test("in-field local image thumbnails are scroll-safe text cells and respect the image switch", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "rich-input-image-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const { Resvg } = await import("@resvg/resvg-js");
  await writeFile(
    join(cwd, "picture.png"),
    new Resvg(
      '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="24"><rect width="32" height="24" fill="red"/></svg>',
    )
      .render()
      .asPng(),
  );
  const f = fixture(t, { cwd, kitty: true });
  f.showImages = true;
  f.editor.setText("./picture.png");
  let rows;
  for (let i = 0; i < 150; i++) {
    rows = f.editor.render(80);
    if (rows.some((row) => row.includes("▀"))) break;
    await wait(20);
  }
  assert.ok(
    rows.some((row) => row.includes("▀")),
    text(rows),
  );
  assert.ok(!rows.some((row) => /\x1b_G|1337;File=/.test(row)), "no opaque image reservation rows in the input");
  assert.match(text(rows), /Image · picture.png/);
  assert.equal(f.editor.getText(), "./picture.png");
  f.showImages = false;
  assert.ok(!f.editor.render(80).some((row) => row.includes("▀")));
});

for (const fullscreen of [false, true])
  test(`real ${fullscreen ? "fullscreen" : "regular"} TUI redraws rich input, owns the native IME marker and submits source`, async (t) => {
    const terminal = new Terminal();
    const host = fullscreen
      ? new tui.TuiAltScreen(terminal, false, tmpdir())
      : new tui.TuiMainScreen(terminal, false, tmpdir());
    const { editor, preview } = fixture(t, { host });
    const container = new tui.Container();
    container.addChild(preview);
    container.addChild(editor);
    if (fullscreen) host.setLayoutRoot(container);
    else host.addChild(container);
    host.setFocus(editor);
    t.after(() => host.stop());
    host.start();
    terminal.input("**hello**");
    await wait(40);
    assert.doesNotMatch(text(terminal.writes), /Live draft/);
    assert.doesNotMatch(text(editor.render(80)), /\*\*/);
    assert.equal(editor.getText(), "**hello**");
    let submitted;
    editor.onSubmit = (value) => {
      submitted = value;
    };
    terminal.input("\r");
    await wait(25);
    assert.equal(submitted, "**hello**");
    assert.equal(editor.getText(), "");
  });
