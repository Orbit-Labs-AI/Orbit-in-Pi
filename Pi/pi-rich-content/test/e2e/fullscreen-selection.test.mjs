import assert from "node:assert/strict";
import { test } from "node:test";
import { installAdapter } from "../../src/markdown/adapter.ts";
import { typesetCells } from "../../src/pictures/math-worker.mjs";
import { fullscreen, selectAll } from "../support/fullscreen.mjs";
import { tui, piVersion, styledTheme } from "../support/host.mjs";

const CODE = "def f(x):\n    return x * 2  # a deliberately long comment that has to wrap at this width";
const ANSWER = [
  "Energy $E=mc^2$ holds.",
  "",
  "```python",
  CODE,
  "```",
  "",
  "> A quoted line",
  "",
  "$$\\int_0^1 x\\,dx$$",
  "",
  "After.",
].join("\n");

const context = { messageType: "assistant", isStreaming: false, availableWidth: 60 };
const answerOf = (adapter, source = ANSWER) =>
  new tui.Markdown(source, 1, 0, styledTheme, undefined, { transform: (value) => adapter.transform(value, context) });

test("a fullscreen selection copies code lines whole, quotes without bars and formulas as LaTeX", async (t) => {
  const oldCaps = tui.getCapabilities();
  const oldCell = tui.getCellDimensions();
  tui.setCapabilities({ images: "kitty", trueColor: true, hyperlinks: false });
  tui.setCellDimensions({ widthPx: 9, heightPx: 18 });
  const adapter = installAdapter(tui, piVersion, {
    enabled: () => true,
    images: () => true,
    placeholders: () => true,
    foreground: () => "#dddddd",
    frames: () => "open",
    math: (request) => typesetCells({ ...request, ...request.cells }),
    sequence: () => {},
    warn: () => assert.fail("native fallback"),
  });
  t.after(() => {
    adapter.dispose();
    tui.setCapabilities(oldCaps);
    tui.setCellDimensions(oldCell);
  });
  const text = await selectAll(fullscreen(t, answerOf(adapter)));
  assert.match(text, /Energy \$E=mc\^2\$ holds\./);
  assert.ok(text.includes(CODE), "the wrapped code line is copied whole, without its panel indentation");
  assert.match(text, /^A quoted line$/m);
  assert.equal(text.split("$$\\int_0^1 x\\,dx$$").length, 2, "a display formula is copied once, as LaTeX");
  assert.doesNotMatch(text, /[│─\u{10eeee}]/u);
  assert.match(text, /After\.$/);
});

const TABLE = [
  "Before.",
  "",
  "| Name | Note | Score |",
  "|---|---|---:|",
  "| Pi | $x^2$ grows | 42 |",
  "| Rex | a cell long enough that the table has to wrap it onto several rows | 7 |",
  "",
  "After.",
].join("\n");

for (const frames of ["open", "boxed"]) {
  test(`a fullscreen selection copies ${frames === "open" ? "an open" : "a boxed"} table as tab-separated rows, wrapped cells whole and formulas as LaTeX`, async (t) => {
    const oldCaps = tui.getCapabilities();
    const oldCell = tui.getCellDimensions();
    tui.setCapabilities({ images: "kitty", trueColor: true, hyperlinks: false });
    tui.setCellDimensions({ widthPx: 9, heightPx: 18 });
    const adapter = installAdapter(tui, piVersion, {
      enabled: () => true,
      images: () => true,
      placeholders: () => true,
      foreground: () => "#dddddd",
      frames: () => frames,
      math: (request) => typesetCells({ ...request, ...request.cells }),
      sequence: () => {},
      warn: () => assert.fail("native fallback"),
    });
    t.after(() => {
      adapter.dispose();
      tui.setCapabilities(oldCaps);
      tui.setCellDimensions(oldCell);
    });
    const text = await selectAll(fullscreen(t, answerOf(adapter, TABLE)));
    // Prose keeps the message padding Pi copies.
    assert.deepEqual(
      text.split("\n").map((line) => line.trimStart()),
      [
        "Before.",
        "",
        "Name\tNote\tScore",
        "Pi\t$x^2$ grows\t42",
        "Rex\ta cell long enough that the table has to wrap it onto several rows\t7",
        "",
        "After.",
      ],
    );
  });
}

test("disposing the renderer restores the host selection methods", () => {
  const prototype = tui.TuiAltScreen.prototype;
  const before = { text: prototype.getActiveSelectionText, columns: prototype.getSelectionColumns };
  const adapter = installAdapter(tui, piVersion, {
    enabled: () => true,
    images: () => false,
    placeholders: () => false,
    foreground: () => "#dddddd",
    math: () => undefined,
    warn: () => {},
  });
  assert.notEqual(prototype.getActiveSelectionText, before.text);
  adapter.dispose();
  assert.equal(prototype.getActiveSelectionText, before.text);
  assert.equal(prototype.getSelectionColumns, before.columns);
});
