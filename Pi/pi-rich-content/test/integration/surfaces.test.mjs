import assert from "node:assert/strict";
import { test } from "node:test";
import { installAdapter } from "../../src/markdown/adapter.ts";
import { paintBackground, paintRows, sampleBackground, restoreBackground } from "../../src/markdown/background.ts";
import { tui, piVersion, styledTheme } from "../support/host.mjs";
import { renderedCells } from "../support/terminal.mjs";
import { createTranslationCard } from "../support/translator.mjs";

const colors = { pink: [80, 32, 75], blue: [24, 58, 96], green: [30, 70, 49] };
const rgbNumber = ([r, g, b]) => (r << 16) | (g << 8) | b;
const background = (rgb) => (text) => `\x1b[48;2;${rgb.join(";")}m${text}\x1b[49m`;
const source = [
  "# Heading",
  "",
  "**Bold** and *italic* with `code`, ~~strike~~, and 中文。",
  "",
  "- First\n  - Nested\n- [x] Done",
  "",
  "| Name | Value |\n| :--- | ---: |\n| 中文 | **42** |",
  "",
  "> A quote with a [link](https://pi.dev).",
  "",
  '```js\nconst value = "literal $x^2$";\n    return value;\n```',
  "",
  "$$x=\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}$$",
  "",
  "```math\n\\sum_{k=1}^n k\n```",
  "",
  "![Image](https://example.test/diagram.png)",
  "",
  "```mermaid\nflowchart TD\n A[Start] --> B[Done]\n```",
].join("\n");

function fixture(t) {
  const original = {
    markdown: tui.Markdown.prototype.render,
    box: tui.Box.prototype.render,
    text: tui.Text.prototype.render,
  };
  const caps = tui.getCapabilities();
  tui.setCapabilities({ images: null, hyperlinks: true, trueColor: true });
  const state = { enabled: true };
  const adapter = installAdapter(tui, piVersion, {
    enabled: () => state.enabled,
    images: () => false,
    foreground: () => "#eeeeee",
    math: () => undefined,
    background: background([38, 40, 46]),
    warn: () => assert.fail("Unexpected native fallback"),
  });
  t.after(() => {
    adapter.dispose();
    tui.setCapabilities(caps);
  });
  return { original, state, adapter };
}

async function assertSolid(lines, width, color, name) {
  assert.ok(lines.length, name);
  assert.ok(
    lines.every((line) => tui.visibleWidth(line) <= width),
    `${name}: overflow`,
  );
  const rows = await renderedCells(lines, width);
  for (let y = 0; y < rows.length; y++)
    for (let x = 0; x < width; x++) {
      assert.equal(rows[y][x].bgDefault, false, `${name}: background hole at row ${y}, column ${x}`);
      assert.equal(rows[y][x].bg, rgbNumber(color), `${name}: wrong background at row ${y}, column ${x}`);
    }
}

for (const [name, color] of Object.entries(colors)) {
  test(`${name} boxes and direct Markdown backgrounds cover every column across Markdown syntax and resize`, async (t) => {
    fixture(t);
    const box = new tui.Box(1, 1, background(color));
    const markdown = new tui.Markdown(source, 0, 0, styledTheme);
    box.addChild(markdown);
    const direct = new tui.Markdown(source, 1, 1, styledTheme, { bgColor: background(color) });
    for (const width of [80, 40, 17, 8, 3, 1, 80]) {
      await assertSolid(box.render(width), width, color, `${name} Box ${width}`);
      await assertSolid(direct.render(width), width, color, `${name} Markdown ${width}`);
    }
  });
}

test("real translator cards preserve full-row backgrounds in collapsed and expanded views", async (t) => {
  fixture(t);
  const theme = {
    bg: (_key, value) => background(colors.pink)(value),
    fg: (_key, value) => `\x1b[37m${value}\x1b[39m`,
  };
  for (const output of [true, false])
    for (const expanded of [true, false]) {
      const card = createTranslationCard(
        { original: source, translated: source, model: "synthetic", requestId: "synthetic" },
        { output, expanded },
        theme,
        { ...tui, markdownTheme: styledTheme },
      );
      await assertSolid(card.render(64), 64, colors.pink, `translator ${output}/${expanded}`);
    }
});

test("host-owned frozen rows are never painted in place, and rows without a background stay the same array", () => {
  const native = Object.freeze(["one", "two"]);
  assert.equal(paintRows(tui, native, 10), native);
  assert.notEqual(paintRows(tui, native, 10, background(colors.blue)), native);
  assert.deepEqual(native, ["one", "two"]);
});

test("Pi paints intact backgrounds once, even when a color contains a zero or 49", async (t) => {
  fixture(t);
  let coats = 0;
  const paint = background(colors.green);
  const counted = (text) => {
    if (text.startsWith("\x1b[48;2;30;70;49m")) coats++;
    return paint(text);
  };
  const content = "Plain\n\x1b[38;2;0;12;49mColor\x1b[39m\n\x1b[38;5;49mIndexed\x1b[39m";
  const box = new tui.Box(1, 1, counted);
  box.addChild(new tui.Text(content, 0, 0));
  const text = new tui.Text(content, 1, 1, counted);
  for (const width of [50, 32, 80]) {
    await assertSolid(box.render(width), width, colors.green, "Box");
    await assertSolid(text.render(width), width, colors.green, "Text");
  }
  assert.equal(coats, 0, "no second coat over a line already painted by Pi");
  const ready = Object.freeze([paint("four"), paint("二二")]);
  assert.equal(paintRows(tui, ready, 4, counted), ready);
  assert.equal(coats, 0);
  const mixed = [ready[0], paint("A\x1b[0049mB  "), paint("A\x1b[;31mB  "), paint("C"), paint("oversize")];
  const drawn = paintRows(tui, mixed, 4, counted);
  assert.equal(drawn[0], ready[0]);
  assert.deepEqual(drawn.map(tui.stripTerminalSequences), ["four", "AB  ", "AB  ", "C   ", "over"]);
  await assertSolid(drawn, 4, colors.green, "resets, padding and clipping");
});

test("an unchanged Box and Text return the identical rows without calling their background again", (t) => {
  fixture(t);
  let calls = 0;
  const counted = (text) => {
    calls++;
    return background(colors.blue)(text);
  };
  const box = new tui.Box(1, 1, counted);
  box.addChild(new tui.Text("A\x1b[0mB", 0, 0));
  const text = new tui.Text("C\x1b[0mD", 1, 1, counted);
  const first = [box.render(20), text.render(20)];
  calls = 0;
  assert.equal(box.render(20), first[0]);
  assert.equal(text.render(20), first[1]);
  assert.equal(calls, 0);
  assert.notEqual(box.render(24), first[0], "another width is drawn again");
});

test("standalone Text and Text inside display-like Boxes restore backgrounds after compound resets", async (t) => {
  fixture(t);
  const value = "Bold \x1b[1mtext\x1b[0;31m red\x1b[39m plain\x1b[22;49m tail";
  const text = new tui.Text(value, 1, 1, background(colors.blue));
  const box = new tui.Box(1, 1, background(colors.green));
  box.addChild(new tui.Text(value, 0, 0));
  await assertSolid(text.render(40), 40, colors.blue, "Text");
  await assertSolid(box.render(40), 40, colors.green, "display-like Box");
});

test("explicit nested backgrounds remain intact and return to the enclosing background", async () => {
  const painted = paintBackground(tui, "A\x1b[48;2;0;49;0mB\x1b[49mC\x1b[0;31mD", 8, background(colors.pink));
  const [cells] = await renderedCells([painted], 8);
  assert.equal(cells[1].bg, 0x003100, "49 is an RGB operand, not a reset");
  for (const x of [0, 2, 3, 4, 5, 6, 7]) assert.equal(cells[x].bg, rgbNumber(colors.pink));
  assert.equal(cells[3].fg, 1, "the compound reset must retain its red foreground");
});

test("SGR composition handles reset order, empty parameters, indexed colors, and colon RGB", async () => {
  for (const reset of ["\x1b[m", "\x1b[0m", "\x1b[49m", "\x1b[1;49m", "\x1b[44;0m", "\x1b[;31m"]) {
    const line = paintBackground(tui, "A" + reset + "B", 5, background(colors.blue));
    await assertSolid([line], 5, colors.blue, JSON.stringify(reset));
  }
  const inner = ["\x1b[0;44m", "\x1b[48;5;49m", "\x1b[48:2::0:49:0m"];
  for (const color of inner) {
    const line = paintBackground(tui, "A" + color + "B\x1b[49mC", 5, background(colors.pink));
    const [cells] = await renderedCells([line], 5);
    assert.notEqual(cells[1].bg, rgbNumber(colors.pink));
    assert.equal(cells[2].bg, rgbNumber(colors.pink));
  }
  assert.deepEqual(sampleBackground((value) => "\x1b[48:2::24:58:96m" + value + "\x1b[49m").rgb, colors.blue);
  assert.deepEqual(sampleBackground((value) => "\x1b[48;5;53m" + value + "\x1b[49m").rgb, [95, 0, 95]);
  assert.deepEqual(sampleBackground((value) => "\x1b[48:5:232m" + value + "\x1b[49m").rgb, [8, 8, 8]);
  assert.equal(sampleBackground((value) => "\x1b[44m" + value + "\x1b[49m").rgb, undefined);
});

test("hyperlinks and non-SGR payloads are preserved exactly", () => {
  const osc = "\x1b]8;;https://example.test/\x07Link\x1b]8;;\x07";
  assert.ok(paintBackground(tui, osc, 20, background(colors.green)).includes(osc));
  const opaque = "\x1b]1337;Custom=\x1b[0m\x07";
  assert.ok(paintBackground(tui, opaque + "x", 8, background(colors.green)).includes(opaque));
  assert.equal(sampleBackground((text) => text).code, undefined);
  assert.equal(sampleBackground((text) => "prefix " + text).code, undefined);
});

test("indexed and nested background scopes restore their parent, without leaking into the next cell", async (t) => {
  fixture(t);
  const outer = new tui.Box(1, 0, background(colors.blue));
  const inner = new tui.Box(1, 0, (value) => "\x1b[48;5;53m" + value + "\x1b[49m");
  inner.addChild(new tui.Markdown("**B**\n\n```js\n1\n```", 0, 0, styledTheme));
  outer.addChild(inner);
  outer.addChild(new tui.Text("Footer", 0, 0));
  const lines = outer.render(32);
  const rows = await renderedCells(
    lines.map((line) => line + "Z"),
    33,
  );
  for (const row of rows) {
    assert.equal(row[0].bg, rgbNumber(colors.blue));
    assert.equal(row[31].bg, rgbNumber(colors.blue));
    assert.equal(row[32].bgDefault, true);
  }
  for (const row of rows.slice(0, -1)) for (let x = 1; x < 31; x++) assert.equal(row[x].bg, 53);
  assert.equal(rows[0][2].bold, true, "background composition must not reset emphasis");
  assert.ok(
    rows
      .at(-1)
      .slice(0, 32)
      .every((cell) => cell.bg === rgbNumber(colors.blue)),
  );
});

test("unterminated OSC payloads stay opaque and do not trigger repeated escape scans", () => {
  const opaque = "\x1b]unclosed" + "\x1b]nested\x1b[0m".repeat(20_000);
  assert.equal(restoreBackground(opaque, "\x1b[45m"), opaque);
  const dcs = "\x1bPpayload\x1b[0m\x1b\\";
  assert.equal(restoreBackground(dcs + "\x1b[0mX", "\x1b[45m"), dcs + "\x1b[0m\x1b[45mX");
});

test("an unpatchable surface fails before any prototype is changed", () => {
  const box = tui.Box.prototype.render;
  const markdown = tui.Markdown.prototype.render;
  const descriptor = Object.getOwnPropertyDescriptor(tui.Text.prototype, "render");
  Object.defineProperty(tui.Text.prototype, "render", { ...descriptor, writable: false });
  try {
    assert.throws(() => installAdapter(tui, piVersion, { enabled: () => true }), /API changed/);
    assert.equal(tui.Box.prototype.render, box);
    assert.equal(tui.Markdown.prototype.render, markdown);
  } finally {
    Object.defineProperty(tui.Text.prototype, "render", descriptor);
  }
});

test("cached redraws, theme changes, reparenting, off/on, and disposal do not retain stale paint", async (t) => {
  const { state, adapter, original } = fixture(t);
  let color = colors.pink;
  const bg = (text) => background(color)(text);
  const box = new tui.Box(1, 0, bg);
  const md = new tui.Markdown("```js\n1\n```\n\n| H |\n| - |\n| V |", 0, 0, styledTheme);
  box.addChild(md);
  const text = new tui.Text("A\x1b[0mB", 0, 0, bg);
  const direct = new tui.Markdown("**Bold**\n\n```js\n1\n```", 0, 0, styledTheme, { bgColor: bg });
  await assertSolid(box.render(40), 40, color, "first");
  const first = box.render(40);
  assert.deepEqual(box.render(40), first);
  text.render(40);
  direct.render(40);
  color = colors.green;
  for (const component of [box, text, direct]) component.invalidate(); // Pi invalidates everything when the theme changes.
  await assertSolid(box.render(40), 40, color, "changed Box");
  await assertSolid(text.render(40), 40, color, "changed Text");
  await assertSolid(direct.render(40), 40, color, "changed Markdown");
  const plain = md.render(40);
  assert.ok(
    plain.some((line) => line.includes("48;2;38;40;46")),
    "plain transcript panels regain their own shade",
  );
  await assertSolid(box.render(40), 40, color, "reparented");
  state.enabled = false;
  adapter.invalidate();
  assert.match(tui.stripTerminalSequences(box.render(40).join("\n")), /```js/);
  state.enabled = true;
  adapter.invalidate();
  await assertSolid(box.render(40), 40, color, "on again");
  adapter.dispose();
  assert.equal(tui.Markdown.prototype.render, original.markdown);
  assert.equal(tui.Box.prototype.render, original.box);
  assert.equal(tui.Text.prototype.render, original.text);
});
