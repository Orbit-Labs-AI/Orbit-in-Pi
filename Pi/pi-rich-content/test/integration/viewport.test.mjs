import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { installAdapter } from "../../src/markdown/adapter.ts";
import { typeset } from "../../src/pictures/math-typeset.mjs";
import { tui, piVersion, plainTheme } from "../support/host.mjs";
import { renderedCells } from "../support/terminal.mjs";

class Terminal {
  columns = 80;
  rows = 4;
  kittyProtocolActive = false;
  writes = [];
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

const source = String.raw`$$A=\begin{pmatrix}a&b\\c&d\\e&f\\g&h\\i&j\\k&l\end{pmatrix}$$`;
const result = typeset({ source: source.slice(2, -2), foreground: "#eeeeee", emPx: 16 });

function fixture(t, protocol, fullscreen) {
  const oldCaps = tui.getCapabilities();
  tui.setCapabilities({ images: protocol, trueColor: true, hyperlinks: false });
  tui.setCellDimensions({ widthPx: 8, heightPx: 16 });
  const adapter = installAdapter(tui, piVersion, {
    enabled: () => true,
    images: () => true,
    foreground: () => "#eeeeee",
    // Test native image anchors/cropping, independent of the launching terminal.
    placeholders: () => false,
    math: () => result,
    warn: () => assert.fail("Unexpected fallback"),
  });
  const terminal = new Terminal();
  const host = fullscreen
    ? new tui.TuiAltScreen(terminal, false, tmpdir())
    : new tui.TuiMainScreen(terminal, false, tmpdir());
  const component = new tui.Markdown(source, 0, 0, plainTheme, undefined, {
    transform: (value, availableWidth) =>
      adapter.transform(value, { messageType: "assistant", isStreaming: false, availableWidth }),
  });
  t.after(() => {
    host.stop();
    adapter.dispose();
    tui.setCapabilities(oldCaps);
  });
  return { terminal, host, component };
}

for (const protocol of ["kitty", "iterm2"]) {
  test(`real main-screen renderer emits ${protocol} formulas and survives resize`, (t) => {
    const { terminal, host, component } = fixture(t, protocol, false);
    host.addChild(component);
    host.start();
    host.renderNow(true);
    assert.ok(terminal.writes.some((value) => value.includes(protocol === "kitty" ? "\x1b_G" : "\x1b]1337;")));
    terminal.columns = 24;
    terminal.resize();
    host.invalidate();
    host.renderNow(true);
    assert.ok(host.render(24).every((line) => !line.includes("\n")));
  });
}

test("real fullscreen layout crops a formula when its image anchor scrolls above the viewport", (t) => {
  const { terminal, host, component } = fixture(t, "kitty", true);
  const content = new tui.Container();
  content.addChild(new tui.Text("Before", 0, 0));
  content.addChild(component);
  content.addChild(new tui.Text("After\nEnd\nMore\nDone", 0, 0));
  const viewport = new tui.ScrollView(content, { primary: true, follow: "none", scrollbar: "hidden" });
  host.setLayoutRoot(viewport);
  host.start();
  host.renderNow(true);
  const anchorRow = content.render(80).findIndex((line) => line.includes("\x1b_G"));
  assert.ok(anchorRow >= 0);
  viewport.scrollTo(anchorRow + 1);
  host.renderNow();
  const first = host.getScreenLines()[0];
  assert.match(first, /\x1b_G/);
  assert.match(first, /(?:,|;)y=[1-9]\d*/, "cropped image must have a positive source-Y offset");
  terminal.columns = 32;
  terminal.rows = 5;
  host.invalidate();
  host.renderNow(true);
  assert.equal(host.getScreenLines().length, 5);
});

test("fullscreen colored Markdown keeps every cell painted while scrolling, resizing, and repainting", async (t) => {
  const oldCaps = tui.getCapabilities();
  tui.setCapabilities({ images: null, trueColor: true, hyperlinks: false });
  const adapter = installAdapter(tui, piVersion, {
    enabled: () => true,
    images: () => false,
    foreground: () => "#eeeeee",
    math: () => undefined,
    warn: () => assert.fail("Unexpected fallback"),
  });
  const terminal = new Terminal();
  terminal.rows = 7;
  const host = new tui.TuiAltScreen(terminal, false, tmpdir());
  let color = "80;32;75";
  const box = new tui.Box(1, 1, (value) => `\x1b[48;2;${color}m${value}\x1b[49m`);
  box.addChild(
    new tui.Markdown(
      Array(8)
        .fill("## Title\n\n| A | B |\n| - | - |\n| 中文 | 42 |\n\n```js\n    const n = 1;\n```\n\n$$\\frac{1}{2}$$")
        .join("\n\n"),
      0,
      0,
      plainTheme,
    ),
  );
  const viewport = new tui.ScrollView(box, { primary: true, follow: "none", scrollbar: "hidden" });
  host.setLayoutRoot(viewport);
  t.after(() => {
    host.stop();
    adapter.dispose();
    tui.setCapabilities(oldCaps);
  });
  host.start();
  for (const [width, offset, rgb] of [
    [80, 0, 0x50204b],
    [30, 7, 0x50204b],
    [15, 25, 0x50204b],
    [80, 3, 0x1e4631],
  ]) {
    if (rgb === 0x1e4631) color = "30;70;49";
    terminal.columns = width;
    host.invalidate();
    host.renderNow(true);
    viewport.scrollTo(offset);
    host.renderNow();
    const lines = host.getScreenLines();
    assert.equal(lines.length, terminal.rows);
    assert.ok(lines.every((line) => tui.visibleWidth(line) <= width));
    const cells = await renderedCells(lines, width);
    assert.ok(
      cells.every((row) => row.every((cell) => !cell.bgDefault && cell.bg === rgb)),
      `width ${width}, offset ${offset}`,
    );
  }
});

test("fullscreen iTerm2 follows the host capability fallback rather than emitting unsafe images", (t) => {
  const { terminal, host, component } = fixture(t, "iterm2", true);
  host.addChild(component);
  host.start();
  host.renderNow(true);
  assert.equal(tui.getCapabilities().images, null);
  assert.ok(!terminal.writes.some((value) => value.includes("\x1b]1337;")));
  assert.ok(component.render(80).join("\n").includes("A ="));
});
