import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { installAdapter } from "../../src/markdown/adapter.ts";
import { tui, sdk, sdkFile, piVersion } from "../support/host.mjs";
import { renderedCells } from "../support/terminal.mjs";
import { createTranslationCard } from "../support/translator.mjs";

// Exercise the real host theme. Its Chalk instance needs attributes enabled in
// this non-TTY subprocess; no live terminal settings or user files are changed.
const hostRequire = createRequire(sdkFile("modes/interactive/theme/theme.js"));
const chalk = (await import(pathToFileURL(hostRequire.resolve("chalk")).href)).default;
const backgrounds = { pink: "80;32;75", blue: "24;58;96", green: "30;70;49" };
const rgb = (value) => value.split(";").reduce((number, part) => (number << 8) | Number(part), 0);
const bg = (value) => (text) => `\x1b[48;2;${value}m${text}\x1b[49m`;
const attributes = ["bold", "italic", "strikethrough", "underline"];
const cases = [
  ["**BOLD**", [["BOLD", { bold: true }]]],
  ["__STRONG__", [["STRONG", { bold: true }]]],
  ["****DEEP****", [["DEEP", { bold: true }]]],
  ["*ITALIC*", [["ITALIC", { italic: true }]]],
  ["***BOTH***", [["BOTH", { bold: true, italic: true }]]],
  ["~~STRIKE~~", [["STRIKE", { strikethrough: true }]]],
  [
    "**OUTER *INNER* TAIL**",
    [
      ["OUTER", { bold: true }],
      ["INNER", { bold: true, italic: true }],
      ["TAIL", { bold: true }],
    ],
  ],
  [
    "~~GONE **HEAVY** REST~~",
    [
      ["GONE", { strikethrough: true }],
      ["HEAVY", { bold: true, strikethrough: true }],
      ["REST", { strikethrough: true }],
    ],
  ],
  ["[**LINK**](https://example.invalid)", [["LINK", { bold: true, underline: true }]]],
  ["`**CODE** ~~RAW~~`", [["**CODE**~~RAW~~", { literalCode: true }]]],
  [String.raw`\*ESC\* \~ESC\~`, [["*ESC*~ESC~", {}]]],
  ["PLAIN", [["PLAIN", {}]]],
];
const source = cases.map(([markdown]) => markdown).join(" ");
const expected = cases.flatMap(([, spans]) =>
  spans.flatMap(([text, style]) =>
    Array.from(text, (char) => ({
      text: char,
      literalCode: Boolean(style.literalCode),
      ...Object.fromEntries(attributes.map((key) => [key, Boolean(style[key])])),
    })),
  ),
);
const ink = (rows) => rows.flat().filter((cell) => cell.text.trim());
const plain = (lines) => tui.stripTerminalSequences(lines.join("\n"));

function assertFormatting(cells, base = {}) {
  assert.equal(cells.map((cell) => cell.text).join(""), expected.map((cell) => cell.text).join(""));
  for (const [index, wanted] of expected.entries())
    for (const key of attributes) {
      // Pi's heading context restores bold after a codespan; the code itself
      // uses theme.code rather than heading bold. Quotes wrap the whole row.
      const inherited = Boolean(base[key]) && !(key === "bold" && wanted.literalCode);
      assert.equal(cells[index][key], wanted[key] || inherited, `${key} at character ${index} (${wanted.text})`);
    }
}
function fixture(t, beforeInstall) {
  const oldCaps = tui.getCapabilities();
  const oldLevel = chalk.level;
  chalk.level = 3;
  tui.setCapabilities({ images: null, trueColor: true, hyperlinks: true });
  sdk.initTheme("dark", false);
  let adapter;
  t.after(() => {
    adapter?.dispose();
    chalk.level = oldLevel;
    tui.setCapabilities(oldCaps);
  });
  beforeInstall?.();
  const state = { enabled: true };
  adapter = installAdapter(tui, piVersion, {
    enabled: () => state.enabled,
    images: () => false,
    foreground: () => "#eeeeee",
    math() {},
    warn: () => assert.fail("Unexpected renderer fallback"),
  });
  const markdown = (text, style) => new tui.Markdown(text, 0, 0, sdk.getMarkdownTheme(), style);
  return { adapter, state, markdown };
}

for (const [name, color] of Object.entries(backgrounds)) {
  test(`${name}: real-theme inline attributes survive inner panels and do not leak past colored cards`, async (t) => {
    const { markdown } = fixture(t);
    const blockSource = "~~~~text\n**LITERAL** ~~UNCHANGED~~\n~~~~\n\n" + source;
    const content = markdown(blockSource);
    const card = new tui.Box(1, 1, bg(color));
    card.addChild(content);
    const after = markdown(source);
    const root = new tui.Container();
    root.addChild(card);
    root.addChild(after);
    for (const width of [80, 40, 17, 8, 80]) {
      const cardLines = card.render(width);
      assert.deepEqual(card.render(width), cardLines, "cached redraw is stable");
      assert.ok(cardLines.every((line) => tui.visibleWidth(line) <= width));
      const rows = await renderedCells(cardLines, width);
      assert.ok(rows.every((row) => row.every((cell) => !cell.bgDefault && cell.bg === rgb(color))));
      assertFormatting(ink(rows).slice(-expected.length));
      const codeText = ink(rows)
        .filter((cell) => !/[│─╭╮╰╯]/u.test(cell.text))
        .map((cell) => cell.text)
        .join("");
      assert.ok(codeText.includes("**LITERAL**~~UNCHANGED~~"), "fenced markup stays literal");
      const following = root.render(width).slice(cardLines.length);
      const followingCells = await renderedCells(following, width);
      assertFormatting(ink(followingCells));
      assert.ok(
        followingCells.every((row) => row.every((cell) => cell.bgDefault)),
        "the following component has no inherited card background",
      );
      assert.equal(content.text, blockSource);
      assert.equal(after.text, source);
    }
  });
}

test("direct colored Markdown preserves inline attributes in headings, lists, quotes, and table cells", async (t) => {
  const { markdown } = fixture(t);
  const variants = [
    ["## " + source, { bold: true }],
    ["- " + source, {}],
    ["> " + source, { italic: true }],
    ["| Header |\n| --- |\n| " + source + " |", {}],
  ];
  for (const [text, base] of variants)
    for (const width of [80, 25, 10]) {
      const lines = markdown("```text\nLITERAL\n```\n\n" + text, { bgColor: bg(backgrounds.blue) }).render(width);
      const rows = await renderedCells(lines, width);
      assert.ok(rows.every((row) => row.every((cell) => !cell.bgDefault && cell.bg === rgb(backgrounds.blue))));
      // Ignore structural rules/quote/list borders, not literal stars or tildes.
      const letters = ink(rows).filter((cell) => !/[│─═╭╮╰╯┬┴┼├┤•◦▪]/u.test(cell.text));
      assertFormatting(letters.slice(-expected.length), base);
    }
});

test("repeated tildes, escaped markers, incomplete spans, and Text logs keep native literal/fence semantics", async (t) => {
  const { markdown } = fixture(t);
  for (const text of [
    "Before ~~~~strike~~~~ after",
    "Before ****bold and ~~~~strike",
    "Before **unfinished",
    "Before ~~unfinished",
  ]) {
    const lines = markdown(text, { bgColor: bg(backgrounds.green) }).render(80);
    assert.equal(plain(lines).trim(), text);
    assert.ok(ink(await renderedCells(lines, 80)).every((cell) => !cell.bold && !cell.italic && !cell.strikethrough));
  }
  const fenced = markdown("~~~~text\n**BOLD** ~~STRIKE~~\n~~~~\n\n**AFTER** ~~AFTERSTRIKE~~ PLAIN");
  const lines = fenced.render(80);
  assert.match(plain(lines), /\*\*BOLD\*\* ~~STRIKE~~/);
  assert.doesNotMatch(plain(lines), /\*\*AFTER\*\*|~~AFTERSTRIKE~~/);
  // Four tildes at block start must not be reclassified as inline deletion.
  const opening = markdown("~~~~strike~~~~");
  opening.render(80);
  assert.equal(opening.cachedTokens.deref().tokens[0].type, "code");
  const literal = new tui.Text("**LOG** ~~LOG~~", 0, 0, bg(backgrounds.pink));
  assert.equal(plain(literal.render(40)).trim(), "**LOG** ~~LOG~~");
  assert.ok(ink(await renderedCells(literal.render(40), 40)).every((cell) => !cell.bold && !cell.strikethrough));
});

test("stream completion, theme changes, reparenting, and on/off preserve inline syntax without stale styles", async (t) => {
  const { markdown, adapter, state } = fixture(t);
  const component = markdown("Before ****OPEN and ~~PENDING");
  const card = new tui.Box(1, 1, bg(backgrounds.pink));
  card.addChild(component);
  assert.match(plain(card.render(80)), /\*\*\*\*OPEN and ~~PENDING/);
  component.setText(source);
  for (const theme of ["dark", "light", "dark"]) {
    sdk.initTheme(theme, false);
    card.invalidate();
    const colored = await renderedCells(card.render(40), 40);
    assertFormatting(ink(colored));
    assert.ok(colored.every((row) => row.every((cell) => cell.bg === rgb(backgrounds.pink))));
    const uncolored = await renderedCells(component.render(40), 40);
    assertFormatting(ink(uncolored));
    assert.ok(uncolored.every((row) => row.every((cell) => cell.bgDefault)));
  }
  for (const enabled of [false, true]) {
    state.enabled = enabled;
    adapter.invalidate();
    assertFormatting(ink(await renderedCells(card.render(40), 40)));
  }
  adapter.dispose();
  assertFormatting(ink(await renderedCells(component.render(40), 40)));
  assert.equal(component.text, source);
});

test("historical Chinese translation labels recover bold without rewriting records or literal examples", async (t) => {
  const translated =
    "**语法说明： **删除线使用 `~~strike~~`。\n\n" +
    "**已验证： **TypeScript 检查通过。\n\n**说明：**紧跟正文。\n\n" +
    "示例：`**bold**`、`__strong__` 和 `****nested bold****`。";
  let historical, originalTokens, nativeOutput;
  const { adapter } = fixture(t, () => {
    historical = new tui.Markdown(translated, 0, 0, sdk.getMarkdownTheme());
    nativeOutput = plain(historical.render(80));
    assert.match(nativeOutput, /\*\*已验证： \*\*/);
    originalTokens = historical.cachedTokens.deref();
  });
  const tokenSnapshot = JSON.stringify(originalTokens);
  const record = Object.freeze({
    status: "translated",
    direction: "output",
    original: "Synthetic answer",
    translated,
    model: "synthetic",
    requestId: "synthetic",
  });
  const saved = JSON.stringify(record);
  const theme = { bg: (_key, text) => bg(backgrounds.pink)(text), fg: (_key, text) => text };
  const check = async (lines, width) => {
    const cells = ink(await renderedCells(lines, width));
    const text = cells.map((cell) => cell.text).join("");
    assert.doesNotMatch(text, /\*\*(?:语法说明|已验证|说明)/);
    for (const [word, bold] of [
      ["语法说明：", true],
      ["已验证：", true],
      ["删除线使用", false],
      ["TypeScript", false],
      ["紧跟正文", false],
    ]) {
      const start = text.indexOf(word);
      assert.ok(start >= 0, word);
      assert.ok(
        cells.slice(start, start + word.length).every((cell) => cell.bold === bold),
        word,
      );
    }
    for (const literal of ["~~strike~~", "**bold**", "__strong__", "****nestedbold****"]) {
      const start = text.indexOf(literal);
      assert.ok(start >= 0, literal);
      assert.ok(
        cells.slice(start, start + literal.length).every((cell) => !cell.bold && !cell.strikethrough),
        literal,
      );
    }
  };
  await check(historical.render(80), 80);
  assert.equal(historical.text, translated);
  assert.equal(JSON.stringify(originalTokens), tokenSnapshot, "cached native tokens remain unchanged");
  for (const expanded of [false, true]) {
    const card = createTranslationCard(record, { output: true, expanded }, theme, {
      ...tui,
      markdownTheme: sdk.getMarkdownTheme(),
    });
    for (const width of [80, 40, 17, 8, 80]) {
      const lines = card.render(width);
      assert.ok(lines.every((line) => tui.visibleWidth(line) <= width));
      assert.deepEqual(card.render(width), lines);
      await check(lines, width);
      const rows = await renderedCells(lines, width);
      assert.ok(rows.every((row) => row.every((cell) => !cell.bgDefault && cell.bg === rgb(backgrounds.pink))));
      if (width === 80)
        assert.ok(plain(lines).includes("语法说明： 删除线使用"), "visible source spacing is preserved");
    }
  }
  assert.equal(JSON.stringify(record), saved);
  adapter.dispose();
  assert.equal(
    plain(historical.render(80)),
    nativeOutput,
    "disabling the display repair returns this host's native grammar",
  );
});

test("CJK recovery leaves actual native code, escapes, math, HTML attributes, URL labels, and Text logs literal", async (t) => {
  const url = "https://example.invalid/**说明：**x";
  const sources = [
    "`**说明：**正文`",
    String.raw`\*\*说明：\*\*正文`,
    "<" + url + ">",
    "[" + url + "](https://example.invalid/target)",
    "$**说明：**正文$",
  ];
  const previous = [];
  const { markdown, adapter, state } = fixture(t, () => {
    for (const text of sources) {
      const component = new tui.Markdown(text, 0, 0, sdk.getMarkdownTheme(), undefined, { renderLatex: false });
      previous.push({ component, lines: component.render(100) });
    }
  });
  const signature = (rows) =>
    ink(rows).map(({ text, bold, italic, strikethrough, underline }) => ({
      text,
      bold,
      italic,
      strikethrough,
      underline,
    }));
  for (const { component, lines } of previous) {
    const expected = signature(await renderedCells(lines, 100));
    assert.deepEqual(signature(await renderedCells(component.render(100), 100)), expected, component.text);
  }
  const html = markdown('<span title="**说明：**正文">value</span>').render(80);
  assert.equal(plain(html).trim(), "value", "HTML renders as its text; attribute values never become bold text");
  const link = markdown("[**说明：**详情](" + url + ")").render(80);
  assert.equal(plain(link).trim(), "说明：详情");
  assert.ok(link.join("").includes("\x1b]8;;" + new URL(url).href), "the target URL is not changed by label recovery");
  const fenced = markdown("```text\n**说明：**正文\n```");
  assert.match(plain(fenced.render(40)), /\*\*说明：\*\*正文/);
  const log = new tui.Text("**说明：**正文", 0, 0, bg(backgrounds.green));
  assert.equal(plain(log.render(40)).trim(), "**说明：**正文");
  const component = markdown("**说明：**正文");
  for (const enabled of [true, false, true]) {
    state.enabled = enabled;
    adapter.invalidate();
    assert.equal(
      plain(component.render(40)).trim(),
      enabled || piVersion !== "1.3.0" ? "说明：正文" : "**说明：**正文",
    );
  }
});

class Terminal {
  columns = 40;
  rows = 6;
  kittyProtocolActive = false;
  start(input, resize) {
    this.input = input;
    this.resize = resize;
  }
  stop() {}
  async drainInput() {}
  write() {}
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

test("fullscreen scrolling across colored/plain boundaries preserves actual inline cell attributes", async (t) => {
  const { markdown } = fixture(t);
  const terminal = new Terminal();
  const host = new tui.TuiAltScreen(terminal, false, tmpdir());
  const root = new tui.Container();
  const card = new tui.Box(1, 1, bg(backgrounds.green));
  card.addChild(markdown(source));
  root.addChild(card);
  root.addChild(new tui.Spacer(1));
  root.addChild(markdown(source));
  root.addChild(new tui.Text("Footer\n".repeat(8), 0, 0));
  const viewport = new tui.ScrollView(root, { primary: true, follow: "none", scrollbar: "hidden" });
  host.setLayoutRoot(viewport);
  t.after(() => host.stop());
  host.start();
  for (const width of [80, 24, 9, 80]) {
    terminal.columns = width;
    host.invalidate();
    host.renderNow(true);
    const document = await renderedCells(root.render(width), width);
    const boundary = card.render(width).length;
    for (const offset of [0, boundary - 1, boundary + 1]) {
      viewport.scrollTo(offset);
      host.renderNow();
      const screen = await renderedCells(host.getScreenLines(), width);
      assert.deepEqual(
        screen,
        document.slice(viewport.scrollTop, viewport.scrollTop + terminal.rows),
        `attribute/background mismatch at width ${width}, offset ${offset}`,
      );
    }
  }
});
