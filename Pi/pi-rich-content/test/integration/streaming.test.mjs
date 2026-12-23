import assert from "node:assert/strict";
import { test } from "node:test";
import { installAdapter } from "../../src/markdown/adapter.ts";
import { typeset, typesetCells } from "../../src/pictures/math-worker.mjs";
import { fullscreen, selectAll } from "../support/fullscreen.mjs";
import { piVersion, sdk, styledTheme, tui } from "../support/host.mjs";

const WIDTH = 60;
const strip = (rows) => rows.map(tui.stripTerminalSequences).join("\n");

function fixture(t, { placeholders = true, options = {} } = {}) {
  const caps = tui.getCapabilities(),
    cell = tui.getCellDimensions();
  tui.setCapabilities({ images: "kitty", trueColor: true, hyperlinks: false });
  tui.setCellDimensions({ widthPx: 9, heightPx: 18 });
  sdk.initTheme("dark", false);
  let widths = 0;
  const host = {
    ...tui,
    visibleWidth: (text) => {
      widths++;
      return tui.visibleWidth(text);
    },
  };
  const adapter = installAdapter(host, piVersion, {
    enabled: () => true,
    images: () => true,
    placeholders: () => placeholders,
    foreground: () => "#dddddd",
    frames: () => "open",
    math: (request) => (request.cells ? typesetCells({ ...request, ...request.cells }) : typeset(request)),
    sequence() {},
    warn: () => assert.fail("native fallback"),
    ...options,
  });
  t.after(() => {
    adapter.dispose();
    tui.setCapabilities(caps);
    tui.setCellDimensions(cell);
  });
  const message = () =>
    new sdk.AssistantMessageComponent(undefined, false, styledTheme, "Thinking", 1, [
      (text, context) => adapter.transform(text, context),
    ]);
  const show = (component, text, streaming) => {
    component.updateContent({ role: "assistant", content: [{ type: "text", text }], stopReason: "stop" }, streaming);
    return component.render(WIDTH);
  };
  return {
    message,
    show,
    measured: (run) => {
      widths = 0;
      run();
      return widths;
    },
  };
}

/** Streams the text in chunks, as a provider does, then ends the message. */
function stream({ message, show }, text, size = 7) {
  const component = message();
  for (let end = size; end < text.length; end += size) show(component, text.slice(0, end), true);
  show(component, text, true);
  return { component, rows: show(component, text, false) };
}

const ANSWER = [
  "Intro with $E=mc^2$.",
  "",
  "```python",
  "def f(x):",
  "    return x * 2",
  "```",
  "",
  "| Name | Note |",
  "|---|---|",
  "| Pi | $x^2$ grows |",
  "",
  "> A quoted line",
  "",
  "$$\\int_0^1 x\\,dx$$",
  "",
  "After.",
].join("\n");

test("an answer that streamed looks like one rendered at once, whatever Pi reused on the way", (t) => {
  const f = fixture(t);
  assert.equal(strip(stream(f, ANSWER).rows), strip(f.show(f.message(), ANSWER, false)));
});

test("a selection in an answer that streamed copies code, tables and formulas like any other", async (t) => {
  const f = fixture(t);
  const { component } = stream(f, ANSWER);
  const text = await selectAll(fullscreen(t, component));
  assert.ok(text.includes("def f(x):\n    return x * 2"), "code without its frame");
  assert.match(text, /Pi\t\$x\^2\$ grows/);
  assert.match(text, /^A quoted line$/m);
  assert.doesNotMatch(text, /[│─\u{10eeee}]/u);
});

for (const [name, source, expected] of [
  ["answer ending in code", "```txt\n汉字🙂é\n```", "汉字🙂é"],
  ["answer ending in a table", "| a | b |\n|---|---|\n|1|2|\n|3|4|", "a\tb\n1\t2\n3\t4"],
  ["two copies of one display formula", "$$x^2$$\n\nAgain\n\n$$x^2$$", "$$x^2$$\n\n Again\n\n$$x^2$$"],
  [
    "identical first and continuation rows of code",
    "```txt\n" + "x".repeat(116) + "\n```\n\nEnd.",
    "x".repeat(116) + "\n\n End.",
  ],
]) {
  test("selecting a streamed " + name + " preserves its contents", async (t) => {
    const f = fixture(t);
    const { component } = stream(f, source);
    assert.equal((await selectAll(fullscreen(t, component))).trim(), expected);
  });
}

test("diagrams and pictures that wait for the end of the stream appear when it ends", (t) => {
  const f = fixture(t, { options: { diagrams: (streaming) => !streaming, visual: () => ["DRAWN"] } });
  const source = "```mermaid\nflowchart LR\nA --> B\n```\n\n![pic](./x.png)\n\nMore text.";
  const component = f.message();
  assert.doesNotMatch(strip(f.show(component, source, true)), /DRAWN/);
  assert.equal(strip(f.show(component, source, false)).match(/DRAWN/g)?.length, 2);
});

test("native formula images survive later parts of the answer on terminals without placeholders", (t) => {
  const f = fixture(t, { placeholders: false });
  const component = f.message();
  f.show(component, "$$x^2$$\n\nMore", true);
  const rows = f.show(component, "$$x^2$$\n\nMore text follows.\n\nAnd more.", true);
  assert.equal(rows.filter((row) => row.includes("\x1b_G")).length, 1);
  assert.doesNotMatch(strip(rows), /[\ue000-\uf8ff]/, "no marker of an earlier render is left");
});

test("a new token costs the block it changes, not the whole answer", (t) => {
  const f = fixture(t);
  const long = Array.from(
    { length: 200 },
    (_, index) => `Paragraph ${index} with **bold** text and \`code\` in it.`,
  ).join("\n\n");
  const component = f.message();
  const first = f.measured(() => f.show(component, long, true));
  const next = f.measured(() => f.show(component, long + " More", true));
  assert.ok(first > 200 && next < 20, `${first} then ${next} width measurements`);
});

test("prose in lists wraps at words", (t) => {
  const f = fixture(t);
  const rows = strip(
    f.show(
      f.message(),
      "- a reasonably long sentence inside a list item that has to wrap somewhere sensible\n  - and a nested one that is also long enough to need a second row of text",
      false,
    ),
  );
  const words = new Set(
    "a reasonably long sentence inside a list item that has to wrap somewhere sensible and nested one is also enough need second row of text".split(
      " ",
    ),
  );
  for (const word of rows.replace(/[•◦]/g, " ").split(/\s+/).filter(Boolean))
    assert.ok(words.has(word), `"${word}" was cut`);
});

test("a formula that cannot stay whole turns only its own paragraph into text", (t) => {
  const f = fixture(t);
  const glued = "x".repeat(50) + "$a+b+c+d$" + "y".repeat(50);
  const rows = f.show(f.message(), `First $x_1$ here.\n\n${glued}\n\nLast $x_2$ here.`, false);
  const cells = strip(rows)
    .split("\n")
    .map((row) => row.match(/\u{10eeee}/gu)?.length ?? 0);
  assert.ok(cells[1] > 0 && cells.at(-1) > 0, "the other paragraphs keep their formula images");
  assert.equal(
    cells.slice(2, -1).reduce((sum, count) => sum + count, 0),
    0,
  );
});
