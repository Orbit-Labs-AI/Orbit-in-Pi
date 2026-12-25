import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { installAdapter } from "../../src/markdown/adapter.ts";
import { MathCache } from "../../src/pictures/math-cache.ts";
import { typesetCells } from "../../src/pictures/math-typeset.mjs";
import { KittyTransport } from "../../src/terminal/kitty.ts";
import { sdk, tui, piVersion, plainTheme } from "../support/host.mjs";
import { terminal as emulator, TerminalImages, writeTerminal } from "../support/terminal.mjs";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const settle = () => new Promise((resolve) => setImmediate(resolve));

class Terminal {
  columns = 50;
  rows = 8;
  kittyProtocolActive = false;
  writes = [];
  start(input, resize) {
    this.input = input;
    this.resize = resize;
  }
  stop() {}
  async drainInput() {}
  write(text) {
    this.writes.push(text);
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

test("retiring an offscreen image never hides another with the same RGB", async () => {
  const term = new TerminalImages();
  const sink = { write: (text) => term.write(text) };
  let screen = [];
  const transport = new KittyTransport({ enabled: () => true, screen: () => screen });
  transport.attach(sink);
  const first = 22,
    second = 0x1000016;
  for (const id of [first, second]) {
    transport.transmit(id, PNG, 2, 1);
    screen.push(...transport.placeholders(id, 2, 1));
  }
  sink.write(screen.join("\n"));
  assert.deepEqual(term.missing(screen), { shown: 2, missing: 0 });
  screen = screen.slice(1);
  transport.retain(screen);
  await Promise.resolve();
  assert.deepEqual(term.missing(screen), { shown: 1, missing: 0 });
  transport.dispose();
  assert.equal(term.held.size, 0);
});

for (const transition of ["renew", "move"])
  test("dispose deletes each terminal's resident image after " + transition, async () => {
    const a = new TerminalImages(),
      b = new TerminalImages();
    const first = { write: (s) => a.write(s) },
      second = { write: (s) => b.write(s) };
    const screen = [];
    const transport = new KittyTransport({ enabled: () => true, screen: () => screen });
    transport.attach(first);
    const id = transport.id("image");
    transport.transmit(id, PNG, 1, 1);
    screen.push(...transport.placeholders(id, 1, 1));
    first.write(screen[0]);
    assert.equal(a.held.size, 1);
    await Promise.resolve();
    if (transition === "renew") transport.renew();
    else {
      transport.attach(second);
      transport.placed(id);
      second.write(screen[0]);
      assert.deepEqual(b.missing(screen), { shown: 1, missing: 0 });
    }
    transport.dispose();
    assert.equal(a.held.size + b.held.size, 0);
  });

test("one resize without a terminal clear retires obsolete widths but never reuploads a reused picture", async (t) => {
  const images = new TerminalImages();
  const writes = [];
  const transport = new KittyTransport({
    enabled: () => true,
    write: (value) => {
      writes.push(value);
      images.write(value);
    },
  });
  t.after(() => transport.dispose());
  for (const id of [1, 2]) transport.transmit(id, PNG, 10, 1);
  await settle();
  writes.length = 0;
  transport.renew();
  transport.placed(1);
  transport.transmit(3, PNG, 8, 1);
  assert.deepEqual([...images.held], [1, 2], "the old frame stays intact during layout");
  await settle();
  assert.deepEqual([...images.held], [1, 3]);
  assert.equal(transport.status().images, 2);
  assert.equal(transport.status().bytes, PNG.length * 2);
  assert.equal(writes.filter((s) => s.includes("a=T")).length, 1);
});

test("reset before a queued flush cannot strand the replacement", async () => {
  const writes = [];
  const transport = new KittyTransport({ enabled: () => true, write: (text) => writes.push(text) });
  transport.transmit(1, PNG, 1, 1);
  transport.reset();
  transport.transmit(2, PNG, 1, 1);
  await settle();
  assert.ok(writes.some((text) => text.includes("a=T") && text.includes("i=2,")));
  assert.ok(!writes.some((text) => text.includes("a=T") && text.includes("i=1,")));
  transport.dispose();
});

/** A PNG that claims this size, for the bookkeeping of pixels. */
function pngOf(width, height) {
  const bytes = Buffer.from(PNG, "base64");
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes.toString("base64");
}

test("layers share terminal pixels and release their share on detach without forgetting offscreen data", async (t) => {
  const terminal = new TerminalImages();
  const sink = { write: (text) => terminal.write(text) };
  const layer = () => {
    const transport = new KittyTransport({ enabled: () => true });
    transport.attach(sink);
    t.after(() => transport.dispose());
    return transport;
  };
  const math = layer(),
    drawings = layer();
  const fill = async (transport, from, count) => {
    for (let n = 0; n < count; n++) transport.transmit(from + n, pngOf(2000, 2000), 10, 2);
    await settle();
  };
  await fill(math, 1, 12);
  assert.equal(math.status().sent, 12, "one busy layer can use more than half the screen");
  await fill(drawings, 20, 6);
  assert.ok(drawings.status().sent > 0 && drawings.status().sent <= 4, "the second layer makes room before upload");
  assert.ok(terminal.held.size <= 16);
  assert.equal(math.status().sent, 12, "transient layers cannot retire the transcript");
  math.detach();
  assert.equal(math.status().images, 12);
  await fill(drawings, 30, 8);
  assert.ok(drawings.status().sent >= 8, "the released pixels are available to the remaining layer");
  assert.equal(terminal.held.size, drawings.status().sent);
});

/** A session of answers with this many formulas each, on a real host whose terminal keeps its images. */
function session(t, { fullscreen, image, size = [80, 24], deferred = false }) {
  const caps = tui.getCapabilities(),
    cells = tui.getCellDimensions();
  tui.setCapabilities({ images: "kitty", trueColor: true, hyperlinks: false });
  tui.setCellDimensions({ widthPx: 9, heightPx: 18 });
  const terminal = Object.assign(new Terminal(), { columns: size[0], rows: size[1] }),
    images = new TerminalImages();
  terminal.write = (text) => {
    images.write(text);
  };
  const host = fullscreen
    ? new tui.TuiAltScreen(terminal, false, tmpdir())
    : new tui.TuiMainScreen(terminal, false, tmpdir());
  let requests = 0;
  const cache = deferred
    ? new MathCache(() => {
        adapter.refreshWaiting();
        host.requestRender();
      })
    : undefined;
  if (cache) t.after(() => cache.dispose());
  const adapter = installAdapter(tui, piVersion, {
    enabled: () => true,
    images: () => true,
    placeholders: () => true,
    foreground: () => "#eeeeee",
    surface: () => host.mode,
    math: (request) => {
      requests++;
      if (cache) return cache.get(request);
      return { data: image, widthPx: 1, heightPx: 1, columns: 4, rows: 1 };
    },
    screen: () => (fullscreen ? host.getScreenLines() : undefined),
    gaveUp: () => {
      adapter.invalidate();
      host.invalidate();
      host.requestRender();
    },
    warn: () => assert.fail("Unexpected renderer fallback"),
  });
  adapter.attachTerminal(terminal);
  const content = new tui.Container(),
    answers = [];
  const view = fullscreen
    ? new tui.ScrollView(content, { primary: true, follow: "end", scrollbar: "hidden" })
    : undefined;
  if (view) host.setLayoutRoot(view);
  else host.addChild(content);
  host.start();
  t.after(() => {
    host.stop();
    adapter.dispose();
    tui.setCapabilities(caps);
    tui.setCellDimensions(cells);
  });
  const show = async () => {
    host.renderNow();
    await settle();
    host.renderNow();
    await settle();
  };
  const add = (text, theme) => {
    answers.push(new tui.Markdown(text, 0, 0, theme));
    content.addChild(answers.at(-1));
    return show();
  };
  return {
    terminal,
    images,
    host,
    adapter,
    view,
    answers,
    add,
    show,
    get requests() {
      return requests;
    },
    answer(formulas) {
      const sources = Array.from({ length: formulas }, (_, i) => `$x_{${answers.length},${i}}$`);
      return add(sources.join(" "), plainTheme);
    },
  };
}

test("the real worker upgrades the visible answer without another input or forced repaint", async (t) => {
  const s = session(t, { fullscreen: true, deferred: true });
  await s.answer(16);
  await until(
    () => {
      const { shown, missing } = s.images.missing(s.host.getScreenLines());
      return shown === 16 && missing === 0;
    },
    "all sixteen uploads on Pi's own next frames",
    { timeoutMs: 12000 },
  );
  assert.equal(s.images.blank.size, 0);
});

for (const [name, image, rounds] of [
  ["1,800 formulas", pngOf(72, 36), 60],
  ["formulas too large for the budget of one screen", pngOf(2000, 2000), 12],
]) {
  test(`fullscreen: every formula on screen has its image, with ${name}`, async (t) => {
    const s = session(t, { fullscreen: true, image });
    for (let n = 0; n < rounds; n++) {
      await s.answer(30);
      assert.equal(s.images.missing(s.host.getScreenLines()).missing, 0, "the newest answer is typeset");
    }
    const rows = s.host.render(80).length;
    for (const top of [0, 7, rows >> 1, (rows >> 1) + 1, 3, rows - 24]) {
      s.view.scrollTo(top);
      await s.show();
      const { shown, missing } = s.images.missing(s.host.getScreenLines());
      assert.ok(shown > 100 && missing === 0, `${missing} of ${shown} missing at row ${top}`);
    }
    assert.equal(s.images.blank.size, 0, "no frame shows cells before their image");
    assert.deepEqual(
      { ...s.adapter.mathStatus(), bytes: 0, sent: 0 },
      { images: rounds * 30, bytes: 0, sent: 0, past: 0 },
    );
    assert.ok(s.images.peak <= 1024 + 400, `the terminal held ${s.images.peak} images at once`);
  });
}

test("fullscreen: a formula right behind the color of a quote, a heading or a link has its image", async (t) => {
  const s = session(t, { fullscreen: true, image: pngOf(72, 36) });
  sdk.initTheme("dark", false);
  await s.add("> $q$ quoted\n\n### $h$ heading\n\n**[$l$ link](https://example.com)**", sdk.getMarkdownTheme());
  assert.deepEqual(s.images.missing(s.host.getScreenLines()), { shown: 3, missing: 0 });
});

test("regular mode: new formulas are typeset and the oldest turn into text, never into empty cells", async (t) => {
  const s = session(t, { fullscreen: false, image: pngOf(72, 36) });
  for (let n = 0; n < 40; n++) await s.answer(30);
  const drawn = s.answers.map((answer) => s.images.missing(answer.render(80)));
  assert.ok(
    drawn.every((answer) => answer.missing === 0),
    "no cell without its image, up the scrollback too",
  );
  assert.ok(
    drawn.slice(-20).every((answer) => answer.shown === 30),
    "the newest answers are typeset",
  );
  assert.equal(drawn[0].shown, 0, "the oldest shows text");
  assert.ok(s.adapter.mathStatus().past > 0 && s.images.held.size <= 1024);
});

test("a resize keeps the images of formulas that still fit", async (t) => {
  const s = session(t, { fullscreen: true, image: pngOf(72, 36) });
  for (let n = 0; n < 5; n++) await s.answer(30);
  const before = s.requests;
  t.after(() => {
    delete process.stdout.columns;
  });
  for (const columns of [100, 60]) {
    Object.defineProperty(process.stdout, "columns", { value: columns, configurable: true });
    s.terminal.columns = columns;
    await s.show();
    assert.equal(s.requests, before, "nothing is typeset again");
    const { shown, missing } = s.images.missing(s.host.getScreenLines());
    assert.ok(shown > 100 && missing === 0);
  }
});

test("SGR image IDs survive real ANSI wrapping and do not inject hidden/dim/inverse styling", async () => {
  const transport = new KittyTransport({ enabled: () => true, write() {} });
  const run = transport.placeholders(0x02080808, 4, 1)[0];
  const lines = tui.wrapTextWithAnsi(`prefix ${run} tail more words wrapping now`, 12);
  const term = emulator(12, lines.length + 1);
  try {
    await writeTerminal(term, lines.join("\r\n"));
    for (let row = 0; row < lines.length; row++)
      for (let column = 0; column < 12; column++) {
        const cell = term.buffer.active.getLine(row).getCell(column);
        assert.equal(Boolean(cell.isDim()), false);
        assert.equal(Boolean(cell.isInvisible()), false);
        assert.equal(Boolean(cell.isInverse()), false);
        assert.ok(cell.isBgDefault());
      }
    const sliced = tui.sliceByColumn(run, 1, 2);
    assert.match(sliced, /\x1b\[38;2;8;8;8m/);
    assert.doesNotMatch(sliced, /\x1b\[58;/);
  } finally {
    term.dispose();
    transport.dispose();
  }
});

for (const fullscreen of [false, true])
  test(`real ${fullscreen ? "fullscreen" : "regular"} host preserves uploads through redraw, resume, scroll and resize`, async (t) => {
    const oldCaps = tui.getCapabilities();
    const oldCells = tui.getCellDimensions();
    tui.setCapabilities({ images: "kitty", trueColor: true, hyperlinks: false });
    tui.setCellDimensions({ widthPx: 9, heightPx: 18 });
    const terminal = new Terminal();
    const originalWrite = terminal.write;
    const host = fullscreen
      ? new tui.TuiAltScreen(terminal, false, tmpdir())
      : new tui.TuiMainScreen(terminal, false, tmpdir());
    const adapter = installAdapter(tui, piVersion, {
      enabled: () => true,
      images: () => true,
      placeholders: () => true,
      foreground: () => "#eeeeee",
      surface: () => host.mode,
      math: (request) => typesetCells({ ...request, ...request.cells }),
      warn: () => assert.fail("Unexpected renderer fallback"),
    });
    adapter.attachTerminal(terminal);
    const component = new tui.Markdown("Before $x_i$ after.\n\n$$\\frac{1}{2}$$\n\nTail", 0, 0, plainTheme);
    const content = new tui.Container();
    content.addChild(component);
    content.addChild(new tui.Text("End\nMore\nDone", 0, 0));
    const viewport = fullscreen
      ? new tui.ScrollView(content, { primary: true, follow: "none", scrollbar: "hidden" })
      : undefined;
    if (viewport) host.setLayoutRoot(viewport);
    else host.addChild(content);
    t.after(() => {
      host.stop();
      adapter.dispose();
      tui.setCapabilities(oldCaps);
      tui.setCellDimensions(oldCells);
      assert.equal(terminal.write, originalWrite);
    });
    host.start();
    host.renderNow(true);
    await settle();
    const uploads = () => terminal.writes.filter((text) => text.includes("a=T")).length;
    assert.ok(uploads() >= 2);
    const first = uploads();
    host.renderNow();
    await settle();
    assert.equal(uploads(), first, "unchanged frames do not reupload");
    terminal.writes.length = 0;
    host.renderNow(true);
    await settle();
    assert.ok(uploads() >= 2, "same-size forced redraw reuploads after host clear");
    const clear = terminal.writes.findIndex((text) => text.includes("\x1b[2J"));
    const upload = terminal.writes.findIndex((text) => text.includes("a=T"));
    assert.ok(clear >= 0 && upload > clear);
    host.stop();
    await settle();
    terminal.writes.length = 0;
    host.start();
    host.renderNow(true);
    await settle();
    assert.ok(uploads() >= 2, "external-editor/suspend stop/start recovers cached formulas");
    if (viewport) {
      viewport.scrollTo(2);
      host.renderNow();
      await settle();
    }
    terminal.columns = 30;
    terminal.rows = 6;
    host.invalidate();
    host.renderNow(true);
    await settle();
    assert.ok(host.render(30).every((line) => tui.visibleWidth(line) <= 30));
    const overlay = host.showOverlay(new tui.Text("Overlay", 0, 0), { width: 12 });
    host.renderNow();
    overlay.hide();
    host.renderNow();
    await settle();
    adapter.dispose();
    assert.equal(terminal.write, originalWrite);
    assert.ok(!component.render(30).join("").includes("\u{10eeee}"));
  });
