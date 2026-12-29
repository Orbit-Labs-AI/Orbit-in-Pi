import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters as strip } from "node:util";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { installAdapter } from "../../src/markdown/adapter.ts";
import { paintBackground } from "../../src/markdown/background.ts";
import { panel } from "../../src/markdown/layout.ts";
import { CopyRoles } from "../../src/markdown/selection.ts";
import { table } from "../../src/markdown/tables.ts";
import { MathCache } from "../../src/pictures/math-cache.ts";
import { typeset, typesetCells } from "../../src/pictures/math-typeset.mjs";
import { tui, piVersion, styledTheme } from "../support/host.mjs";

const PLACEHOLDER = String.fromCodePoint(0x10eeee);
const context = { messageType: "assistant", isStreaming: false, availableWidth: 80 };

function countingTui() {
  const counts = { visibleWidth: 0 };
  return {
    counts,
    host: {
      ...tui,
      visibleWidth: (text) => {
        counts.visibleWidth++;
        return tui.visibleWidth(text);
      },
    },
  };
}

function capabilities(t, images) {
  const oldCaps = tui.getCapabilities();
  const oldCell = tui.getCellDimensions();
  tui.setCapabilities({ images, trueColor: true, hyperlinks: false });
  tui.setCellDimensions({ widthPx: 9, heightPx: 18 });
  t.after(() => {
    tui.setCapabilities(oldCaps);
    tui.setCellDimensions(oldCell);
  });
}

const answer = (index) =>
  [
    `## 答案 ${index}`,
    "",
    "中文**加粗**和 `code`，公式 $a^2+b^2$。",
    "",
    "| a | b |",
    "|---|---|",
    `| ${index} | 二 |`,
    "",
    "```ts",
    `const value = ${index};`,
    "```",
    "",
    "$$\\frac{1}{2}$$",
  ].join("\n");

test("a panel, table and background use each fitted row's first measurement", () => {
  const measured = [];
  const host = {
    ...tui,
    visibleWidth(text) {
      measured.push(text);
      return tui.visibleWidth(text);
    },
  };
  const value = "price 中文";
  const border = (text) => text;
  const background = (text) => `\x1b[48;2;20;30;40m${text}\x1b[49m`;
  const lines = panel(host, { width: 28, label: "A", content: [value], paint: { border, background }, center: true });
  assert.equal(strip(lines[1]), "│        price 中文        │");
  assert.equal(measured.filter((text) => text.includes(value)).length, 1);
  measured.length = 0;
  const cell = { tokens: [{ type: "text", raw: value }] };
  const cells = table(
    host,
    { type: "table", header: [cell], rows: [] },
    {
      width: 28,
      theme: styledTheme,
      inline: (tokens) => tokens[0].raw,
    },
  );
  assert.match(strip(cells[1]), /price 中文/);
  assert.deepEqual(measured, [value]);
  measured.length = 0;
  assert.equal(strip(paintBackground(host, value, 12, background)), value + "  ");
  assert.deepEqual(measured, [value]);
});

test("a paragraph with formulas is drawn once, and asks for each formula once", (t) => {
  capabilities(t, "kitty");
  const asked = [];
  const adapter = installAdapter(tui, piVersion, {
    enabled: () => true,
    images: () => true,
    placeholders: () => true,
    foreground: () => "#dddddd",
    math: (request) => {
      asked.push(request.source);
      return typesetCells({ ...request, ...request.cells });
    },
    sequence: () => {},
    warn: () => assert.fail("native fallback"),
  });
  t.after(() => adapter.dispose());
  // At this width a line ends within the second formula.
  new tui.Markdown("其中其中 $a+b$ 是其中 $c+d$ 与 $e+f$ 之和", 0, 0, styledTheme).render(30);
  assert.deepEqual(asked, ["a+b", "c+d", "e+f"]);
});

test("the terminal is asked once for all answers of a drawing, and again before pictures are sent", async (t) => {
  capabilities(t, "kitty");
  const asked = {};
  const ask = (name, answer) => () => {
    asked[name] = (asked[name] ?? 0) + 1;
    return answer;
  };
  let sent = 0;
  let live = true;
  const adapter = installAdapter(tui, piVersion, {
    enabled: () => live,
    images: ask("images", true),
    placeholders: ask("placeholders", true),
    surface: ask("surface", "fullscreen"),
    columns: ask("columns", 80),
    foreground: () => "#dddddd",
    math: (request) => typesetCells({ ...request, ...request.cells }),
    sequence: () => sent++,
    warn: () => assert.fail("native fallback"),
  });
  t.after(() => adapter.dispose());
  const answers = Array.from(
    { length: 30 },
    (_, n) => new tui.Markdown("$a$ and $b$ ".repeat(9) + n, 0, 0, styledTheme),
  );
  const draw = () => {
    for (const name of Object.keys(asked)) asked[name] = 0;
    answers.forEach((answer) => answer.render(80));
    return { ...asked };
  };
  asked.images = 0;
  assert.deepEqual(draw(), { images: 1, surface: 1, columns: 1, placeholders: 1 });
  live = false;
  await Promise.resolve();
  assert.equal(sent, 0, "turned off since it was drawn");
  live = true;
  assert.deepEqual(
    draw(),
    { images: 0, surface: 1, columns: 1, placeholders: 0 },
    "unchanged answers have no question",
  );
});

test("a width change keeps Pi's code colors where Pi wraps again, but never across a change of theme", async (t) => {
  let columns = 80;
  let color = "#dddddd";
  const adapter = installAdapter(tui, piVersion, {
    enabled: () => true,
    images: () => false,
    columns: () => columns,
    foreground: () => color,
    math: () => assert.fail("no math"),
    warn: () => assert.fail("native fallback"),
  });
  t.after(() => adapter.dispose());
  const code = "```js\nconst state = 'visible';\n```";
  const answer = new tui.Markdown(code, 0, 0, styledTheme);
  const other = new tui.Markdown("in view", 0, 0, styledTheme);
  const draw = () => {
    const rows = answer.render(columns);
    assert.ok(rows.every((row) => tui.visibleWidth(row) <= columns));
    return answer.blocks.deref().get(code).highlightedCode;
  };
  const before = draw();
  await Promise.resolve();
  columns = 16;
  assert.equal(draw(), before);
  await Promise.resolve();
  color = "#222222";
  other.render(columns);
  await Promise.resolve();
  columns = 70;
  assert.notEqual(draw(), before, "the colors also change in an answer that was out of sight");
});

test("only the first formula that could use picture cells checks whether Pi keeps them together", async (t) => {
  capabilities(t, "kitty");
  const width = t.mock.fn(tui.visibleWidth);
  const wrap = t.mock.fn(tui.wrapTextWithAnsi);
  let ready = false;
  const adapter = installAdapter({ ...tui, visibleWidth: width, wrapTextWithAnsi: wrap }, piVersion, {
    enabled: () => true,
    images: () => true,
    placeholders: () => ready,
    foreground: () => "#dddddd",
    math: () => undefined,
    warn: () => assert.fail("native fallback"),
  });
  t.after(() => adapter.dispose());
  const checks = () =>
    [width, wrap].map((fn) => fn.mock.calls.filter(({ arguments: [text] }) => text.includes(PLACEHOLDER)).length);
  assert.deepEqual(checks(), [0, 0], "starting Pi");
  const draw = (text) => new tui.Markdown(text, 0, 0, styledTheme).render(40);
  draw("plain text");
  draw("No placeholder support: $a$");
  assert.deepEqual(checks(), [0, 0]);
  await Promise.resolve();
  ready = true;
  draw("$a$ and $b$");
  assert.deepEqual(checks(), [1, 1]);
  await Promise.resolve();
  draw("$c$");
  assert.deepEqual(checks(), [1, 1], "the answer lasts for this installation of Pi's renderer");
});

function previews(t, math) {
  capabilities(t, "kitty");
  const previews = [];
  const visible = new WeakSet();
  const host = {
    ...tui,
    renderLatex(source, options) {
      previews.push(source);
      return tui.renderLatex(source, options);
    },
  };
  const adapter = installAdapter(host, piVersion, {
    enabled: () => true,
    images: () => true,
    placeholders: () => true,
    foreground: () => "#dddddd",
    visible: (component) => visible.has(component),
    math,
    sequence() {},
    warn: () => assert.fail("native fallback"),
  });
  t.after(() => adapter.dispose());
  const markdown = (text, shown = false) => {
    const component = new tui.Markdown(text, 0, 0, styledTheme);
    if (shown) visible.add(component);
    return component;
  };
  return { adapter, previews, markdown };
}

test("visible and hidden repetitions share one preview, then all show the finished picture", async (t) => {
  const cache = new MathCache(() => {});
  t.after(() => cache.dispose());
  const priorities = [];
  const {
    adapter,
    previews: drawn,
    markdown,
  } = previews(t, (request, shown) => {
    if (request.source === "x^2") priorities.push(shown());
    return cache.get(request, shown);
  });
  const hidden = markdown("Energy $x^2$.");
  const repeated = markdown("$x^2$ ".repeat(50), true);
  const tagged = markdown("<sup>$x^2$</sup> <sub>$2$</sub>", true);
  const display = markdown("$$\\sqrt{x}$$");
  const text = (component) => strip(component.render(80).join("")).trim();
  assert.equal(text(hidden), "Energy x².");
  assert.equal(text(repeated).match(/x²/g).length, 50);
  assert.equal(text(tagged), "x² 2", "HTML must not reinterpret the math preview");
  assert.match(text(display), /√/);
  assert.deepEqual(priorities, [false, true], "promote the hidden request just once");
  assert.deepEqual(drawn, ["x^2", "2", "\\sqrt{x}"], "the display uses Pi's preview, not a second text layout");
  await until(() => cache.status().pending === 0, "formulas have finished");
  adapter.refreshWaiting();
  for (const component of [hidden, repeated, tagged, display]) {
    assert.ok(text(component).includes(PLACEHOLDER));
    assert.ok(!text(component).includes("\ufffd"));
  }
  assert.deepEqual(tagged.render(80), markdown("$x^2$ $2$").render(80), "even the Kitty colors survive HTML");
  assert.equal(adapter.refreshWaiting(), 0);
});

test("a long history still shares earlier previews, but a new theme or worker turn replaces them", async (t) => {
  const picture = typesetCells({
    source: "x^2",
    foreground: "#dddddd",
    emPx: 18,
    mode: "inline",
    cellWidthPx: 9,
    cellHeightPx: 18,
    maxColumns: 24,
    maxRows: 1,
  });
  let ready = false;
  const { adapter, previews: drawn, markdown } = previews(t, () => (ready ? picture : "waiting"));
  const history = ["$x^2$", ...Array.from({ length: 500 }, (_, index) => "$y_{" + index + "}$")].join(" ");
  const first = markdown(history);
  first.render(80);
  const visible = markdown("$x^2$ $x^2$", true);
  assert.match(strip(visible.render(80)[0]), /x² x²/);
  assert.equal(drawn.filter((text) => text === "x^2").length, 1, "promoting an earlier row never lays it out again");
  assert.ok(drawn.length < history.split(" ").length, "provisional layouts stay bounded");
  ready = true;
  adapter.invalidate();
  assert.ok(visible.render(80)[0].includes(PLACEHOLDER), "a theme change cannot reuse a stale preview");
  ready = false;
  markdown("$z$").render(80);
  await Promise.resolve();
  ready = true;
  assert.ok(markdown("$z$").render(80)[0].includes(PLACEHOLDER), "a new drawing after a worker turn is fresh");
});

test("an unchanged component returns its identical rows without measuring them again", (t) => {
  capabilities(t, "kitty");
  const { counts, host } = countingTui();
  const adapter = installAdapter(host, piVersion, {
    enabled: () => true,
    images: () => true,
    placeholders: () => false,
    foreground: () => "#ffffff",
    math: (request) => typeset(request),
    warn: () => {},
    frames: () => "open",
  });
  t.after(() => adapter.dispose());
  const components = Array.from(
    { length: 30 },
    (_, index) =>
      new tui.Markdown(answer(index), 1, 0, styledTheme, undefined, {
        transform: (value) => adapter.transform(value, context),
      }),
  );
  const boxed = new tui.Markdown(
    answer(99),
    1,
    0,
    styledTheme,
    { bgColor: (text) => `\x1b[48;2;20;30;40m${text}\x1b[49m` },
    { transform: (value) => adapter.transform(value, context) },
  );
  components.push(boxed);
  const first = components.map((component) => component.render(80));
  assert.ok(
    first.some((rows) => rows.some((row) => row.includes("\x1b_G"))),
    "display math uses native image rows",
  );
  counts.visibleWidth = 0;
  const second = components.map((component) => component.render(80));
  second.forEach((rows, index) => assert.equal(rows, first[index], `component ${index} returned a new array`));
  assert.equal(counts.visibleWidth, 0);
});

test("another width draws an answer without coloring its code again or keeping what its old rows stood for", (t) => {
  capabilities(t, null);
  const adapter = installAdapter(tui, piVersion, {
    enabled: () => true,
    images: () => false,
    foreground: () => "#dddddd",
    math: () => undefined,
    warn: () => assert.fail("native fallback"),
  });
  t.after(() => adapter.dispose());
  let colored = 0;
  const theme = { ...styledTheme, highlightCode: (code) => (colored++, styledTheme.highlightCode(code)) };
  const { mock } = t.mock.method(CopyRoles.prototype, "clean");
  const block = (index) => "~~~js\nconst a = " + index + ";\n~~~\n\n> <pre>quoted " + index + "</pre>";
  const component = new tui.Markdown(Array.from({ length: 20 }, (_, index) => block(index)).join("\n\n"), 0, 0, theme);
  const first = component.render(80);
  assert.equal(colored, 40);
  for (const width of [60, 40, 60, 80]) component.render(width);
  assert.deepEqual(component.render(80), first);
  assert.equal(colored, 40);
  const known = mock.calls.map((call) => call.arguments[1].roles.length);
  assert.deepEqual(new Set(known), new Set([20 * 5]), "a frame and a line, and in the quote its bar besides");
});

test("the source of an answer is read as often for hundreds of blocks of code with tabs as for one", (t) => {
  capabilities(t, null);
  const adapter = installAdapter(tui, piVersion, {
    enabled: () => true,
    images: () => false,
    foreground: () => "#dddddd",
    math: () => undefined,
    warn: () => assert.fail("native fallback"),
  });
  t.after(() => adapter.dispose());
  const reads = [1, 300].map((count) => {
    const source = Array.from({ length: count }, (_, index) => "~~~\n" + index + "\tvalue\n~~~").join("\n\n");
    const component = new tui.Markdown(source, 0, 0, styledTheme);
    let times = 0;
    Object.defineProperty(component, "text", { get: () => (times++, source) });
    assert.equal(component.render(80).filter((row) => row.includes("value")).length, count);
    return times;
  });
  assert.equal(reads[1], reads[0]);
});

test("a finished formula repaints only the components that were waiting for it", (t) => {
  capabilities(t, "kitty");
  let ready = false;
  const adapter = installAdapter(tui, piVersion, {
    enabled: () => true,
    images: () => true,
    placeholders: () => true,
    foreground: () => "#dddddd",
    math: (request) => (ready ? typesetCells({ ...request, ...request.cells }) : "waiting"),
    sequence: () => {},
    warn: () => {},
    frames: () => "open",
  });
  t.after(() => adapter.dispose());
  const markdown = (source) =>
    new tui.Markdown(source, 0, 0, styledTheme, undefined, { transform: (value) => adapter.transform(value, context) });
  const plain = Array.from({ length: 20 }, (_, index) => markdown(`Answer ${index} with **bold** text.`));
  const formula = markdown("Energy $E=mc^2$ here.\n\n$$\\int_0^1 x\\,dx$$");
  const all = [...plain, formula];
  const before = all.map((component) => component.render(60));
  assert.equal(
    before.at(-1).some((row) => row.includes(PLACEHOLDER)),
    false,
  );
  ready = true;
  assert.equal(adapter.refreshWaiting(), 1);
  const after = all.map((component) => component.render(60));
  plain.forEach((_, index) => assert.equal(after[index], before[index], `plain answer ${index} was repainted`));
  assert.notEqual(after.at(-1), before.at(-1));
  assert.ok(after.at(-1).some((row) => row.includes(PLACEHOLDER)));
  assert.equal(adapter.refreshWaiting(), 0, "a finished component is no longer waiting");
  assert.match(strip(after[0].join("\n")), /Answer 0 with bold text/);
});
