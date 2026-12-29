import assert from "node:assert/strict";
import { Session } from "node:inspector/promises";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { installAdapter } from "../../src/markdown/adapter.ts";
import { typeset, typesetCells } from "../../src/pictures/math-typeset.mjs";
import { answers } from "../support/answers.mjs";
import { fullscreen, selectAll } from "../support/fullscreen.mjs";
import { piVersion, sdk, styledTheme, tui } from "../support/host.mjs";
import { Terminal } from "../support/viewer.mjs";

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
    math: (request) => {
      try {
        return request.cells ? typesetCells({ ...request, ...request.cells }) : typeset(request);
      } catch {
        return undefined;
      }
    },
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
  const show = (component, text, streaming, width = WIDTH) => {
    component.updateContent({ role: "assistant", content: [{ type: "text", text }], stopReason: "stop" }, streaming);
    return component.render(width);
  };
  return {
    adapter,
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
function stream({ message, show }, text, size = 7, width = WIDTH) {
  const component = message();
  for (let end = size; end < text.length; end += size) show(component, text.slice(0, end), true, width);
  show(component, text, true, width);
  return { component, rows: show(component, text, false, width) };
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

test("mixed answers stream to the same styled rows as a single update, even across narrow wraps", (t) => {
  const f = fixture(t);
  const next = answers(31);
  const docs = [
    ANSWER,
    "> $x^2$ and **bold**\n>\n> 1. a long item with $a+b$ here\n>    - nested",
    "<details><summary>Title</summary>\n\nA [link][ref].\n\n</details>\n\n[ref]: https://pi.dev",
    ...Array.from({ length: 5 }, () => next(850)),
  ];
  for (const [index, text] of docs.entries()) {
    for (const width of [19, 45, 90]) {
      const expected = f.show(f.message(), text, false, width);
      assert.deepEqual(stream(f, text, 27, width).rows, expected, `document ${index}, width ${width}`);
    }
  }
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

test("an unchanged block stays laid out between streamed updates, even across a collection", async (t) => {
  const inspector = new Session();
  inspector.connect();
  t.after(() => inspector.disconnect());
  let highlights = 0;
  let streaming = true;
  const { adapter } = fixture(t);
  const source = "```ts\nlet before = 1;\n```\n\nAfter";
  const theme = {
    ...styledTheme,
    highlightCode: (code) => {
      highlights++;
      return styledTheme.highlightCode(code);
    },
  };
  const component = new tui.Markdown(source, 0, 0, theme, undefined, {
    transform: (value, availableWidth) =>
      adapter.transform(value, { messageType: "assistant", isStreaming: streaming, availableWidth }),
  });
  const draw = () => component.render(WIDTH);
  const collect = async () => {
    await turn();
    await inspector.post("HeapProfiler.collectGarbage");
  };
  const held = () => [component.blocks, component.lexedBlocks];
  const released = async (refs, reason) => {
    await collect();
    assert.deepEqual(
      refs.map((ref) => ref.deref()),
      [undefined, undefined],
      reason,
    );
  };
  assert.match(strip(draw()), /let before = 1/);
  assert.equal(highlights, 1);
  await collect();
  assert.ok(
    held().every((ref) => ref.deref()),
    "Pi keeps both the parsed and styled prefix for the next delta",
  );
  component.setText(source + " more");
  assert.match(strip(draw()), /After more/);
  assert.equal(highlights, 1);
  streaming = false;
  component.setText(source + " more.");
  assert.match(strip(draw()), /After more\./);
  await released(held(), "a finished answer releases Pi's blocks");
  streaming = true;
  for (const [reason, invalidate] of [
    ["component invalidation", () => component.invalidate()],
    ["adapter invalidation", () => adapter.invalidate()],
    ["another stream", () => new tui.Markdown("Next", 0, 0, theme, undefined, component.options).render(WIDTH)],
    ["disposal", () => adapter.dispose()],
  ]) {
    component.setText(source + " " + reason);
    draw();
    const refs = held();
    invalidate();
    await released(refs, reason);
  }
});

test("the adapter does not measure Pi's prose rows, on the first draw or while appending", (t) => {
  const f = fixture(t);
  const long = Array.from(
    { length: 200 },
    (_, index) => `Paragraph ${index} with **bold** text and \`code\` in it.`,
  ).join("\n\n");
  const component = f.message();
  const first = f.measured(() => f.show(component, long, true));
  const next = f.measured(() => f.show(component, long + " More", true));
  assert.deepEqual({ first, next }, { first: 0, next: 0 });
  assert.match(strip(component.render(WIDTH)), /Paragraph 199 .* More/);
});

test("opening and closing a pane does not remeasure the padded rows Pi already fitted", (t) => {
  const { measured } = fixture(t);
  const component = new tui.Markdown("Family 👨‍👩‍👧‍👦 and café.", 2, 0, styledTheme);
  for (const width of [80, 40, 80]) {
    const calls = measured(() => {
      const rows = component.render(width);
      assert.equal(rows.length, 1);
      assert.equal(tui.visibleWidth(rows[0]), width);
      assert.equal(strip(rows).trim(), component.text);
    });
    assert.equal(calls, 0);
  }
});

test("trailing spaces cannot hide a cluster joined to the left margin", (t) => {
  fixture(t);
  const text = "\u093e".repeat(9) + "\u200d".repeat(7) + " \nend";
  const component = new tui.Markdown(text, 1, 0, styledTheme);
  for (const width of [16, 4, 16]) {
    const rows = component.render(width);
    assert.ok(rows.every((line) => tui.visibleWidth(line) <= width));
    assert.equal(strip(rows).replace(/\s/g, "").endsWith("end"), true);
  }
});

test("a mark that joins the blank behind the number of its item makes no row too wide", (t) => {
  fixture(t);
  const theme = { ...styledTheme, listBullet: (text) => `\x1b[35m${text}\x1b[39m` };
  for (let width = 1; width < 24; width++)
    for (const row of new tui.Markdown("123. \u200c\u093e|\u200cabc👨‍👩‍👧‍👦", 1, 0, theme).render(width))
      assert.ok(tui.visibleWidth(row) <= width, `${width}: ${JSON.stringify(row)}`);
});

test("a streamed unbreakable cluster cannot crash Pi's main screen", (t) => {
  const { message, show } = fixture(t);
  const component = message();
  const terminal = new Terminal();
  const screen = new tui.TuiMainScreen(terminal, false, tmpdir());
  screen.addChild(component);
  screen.start();
  t.after(() => screen.stop());
  show(component, "Hello", true, terminal.columns);
  screen.doRender();
  const text = "Hello\n\n" + "\u093e".repeat(terminal.columns + 5);
  const rows = show(component, text, true, terminal.columns);
  screen.doRender();
  assert.ok(rows.every((line) => tui.visibleWidth(line) <= terminal.columns));
  assert.match(strip(show(component, text + "\n\nStill here.", false, terminal.columns)), /Still here/);
  screen.doRender();
});

test("an oversized cluster is clipped once, including beside a picture or after a transform", (t) => {
  fixture(t);
  const cluster = "\u093e".repeat(10);
  const component = new tui.Markdown("source", 0, 0, styledTheme, undefined, {
    transform: () => "a " + cluster + " $x^2$ b",
  });
  const narrow = component.render(8);
  assert.equal(narrow.length, 3, "no extra blank row from wrapping twice");
  assert.ok(narrow.some((line) => line.includes("\u{10eeee}")));
  const joined = new tui.Markdown("क" + cluster, 1, 0, styledTheme);
  for (const width of [1, 2, 3, 4, 8, 10, 12, 80]) {
    for (const doc of [component, joined])
      assert.ok(
        doc.render(width).every((line) => tui.visibleWidth(line) <= width),
        "width " + width,
      );
  }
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

test("a formula that cannot be typeset stays text and leaves the others in its paragraph alone", (t) => {
  const f = fixture(t);
  const rows = strip(f.show(f.message(), "First $x_1$, then $\\undefined$ and $x_2$ here.", false));
  assert.equal(rows.match(/\u{10eeee}\p{M}*(?!\p{M}|\u{10eeee})/gu).length, 2);
  assert.match(rows, /\\undefined/);
});
