#!/usr/bin/env node
// Times what people wait for, on this machine and without a model or a terminal: node scripts/benchmark.mjs [name…] [--json]
// Each measurement runs in a process of its own. --plugin <folder> measures another checkout with this script.
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { setImmediate as turn, setTimeout as pause } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { host, hostPackageDir } from "../../../scripts/pi/host.mjs";
import { answers } from "../test/support/answers.mjs";

const HERE = fileURLToPath(new URL("..", import.meta.url));
const WIDTH = 110;
const QUIET_MS = 500;
const PICTURE = "\u{10eeee}";
const round = (ms) => Math.round(ms * 10) / 10;

const MEASUREMENTS = {
  typing: { about: "a key in a draft of 200 lines, until its rows are drawn", run: typing, native: true },
  "first-formula": { about: "a formula closes in a new session, until its picture is drawn", run: firstFormula },
  stream: { about: "an answer of 24,000 characters arrives in pieces of 24", run: stream, native: true },
  history: {
    about: "300 answers, with pictures settled before a resize and again before a new theme",
    run: history,
    native: true,
  },
  resume: { about: "60 answers full of formulas are opened, until every formula is a picture", run: resume },
  viewer: { about: "file click to first complete picture on the terminal, in new and running Chrome", viewer: true },
  interaction: { about: "a quiet HTML page, then clicking, typing, scrolling and dragging", viewer: true },
  "document-scroll": { about: "PDF, Word and Excel at 60 wheel ticks a second", viewer: true },
};

/** One session's renderer: the real adapter, formula cache and repaint, and the components Pi draws answers with. */
async function session(plugin, native) {
  const sdk = await import(pathToFileURL(host().sdkEntry));
  const tui = await import(pathToFileURL(join(hostPackageDir("@earendil-works/pi-tui"), "dist", "index.js")));
  sdk.initTheme("dark", false);
  tui.setCapabilities({ images: "kitty", hyperlinks: true, trueColor: true });
  tui.setCellDimensions({ widthPx: 14, heightPx: 32 });
  const load = (path) => import(pathToFileURL(join(plugin, path)).href);
  let adapter;
  let math;
  let drawn = () => {};
  let viewport;
  if (!native) {
    const [{ installAdapter }, { MathCache }, { Repaint }] = await Promise.all(
      ["src/markdown/adapter.ts", "src/pictures/math-cache.ts", "src/app/repaint.ts"].map(load),
    );
    const repaint = new Repaint(() => {
      adapter.refreshWaiting();
      drawn();
    });
    math = new MathCache(() => repaint.request("waiting"));
    adapter = installAdapter(tui, sdk.VERSION, {
      enabled: () => true,
      images: () => true,
      placeholders: () => true,
      foreground: () => "#dddddd",
      math: (request, visible) => math.get(request, visible),
      sequence() {},
      screen: () => viewport,
      warn(message) {
        throw new Error(message);
      },
    });
  }
  const transforms = native ? [] : [(source, context) => adapter.transform(source, context)];
  const answer = (text) => {
    const component = new sdk.AssistantMessageComponent(
      undefined,
      false,
      sdk.getMarkdownTheme(),
      "Thinking",
      1,
      transforms,
    );
    const update = (value, streaming) =>
      component.updateContent(
        { role: "assistant", content: [{ type: "text", text: value }], stopReason: "stop" },
        streaming,
      );
    if (text !== undefined) update(text, false);
    return { update, render: (width = WIDTH) => component.render(width), invalidate: () => component.invalidate() };
  };
  /** Pi's prompt editor, with the plugin's input field unless Pi is measured alone. */
  const field = async (text) => {
    const theme = { borderColor: (line) => line, selectList: {} };
    const screen = { terminal: { rows: 50, columns: WIDTH }, mode: "regular", requestRender() {} };
    if (!native) {
      const { installRichInput } = await load("src/input/editor.ts");
      const plain = { ...sdk.getMarkdownTheme(), mark: (line) => line };
      const drawing = { lines: [], provisional: false };
      const nothing = { changed() {}, retain() {}, clear() {}, invalidate() {} };
      const always = { rendered: () => true, assists: () => true, nativeEditor: () => true, sourceKey: () => "key" };
      const drawn = { epoch: () => 0, theme: () => plain, picture: () => drawing, image: () => drawing };
      installRichInput(sdk.CustomEditor, tui, { ...nothing, ...always, ...drawn });
    }
    const editor = new sdk.CustomEditor(screen, theme, tui.getKeybindings());
    editor.setText(text);
    return editor;
  };
  return {
    answer,
    field,
    math,
    onDraw: (listener) => (drawn = listener),
    show: (rows) => (viewport = rows.slice(-40)),
    repaint: () => adapter?.invalidate(),
    async close() {
      adapter?.dispose();
      await math?.dispose();
    },
  };
}

async function firstFormula({ answer, onDraw }) {
  const component = answer("");
  const start = performance.now();
  const shown = new Promise((done) =>
    onDraw(() => {
      component.invalidate();
      if (component.render().some((line) => line.includes(PICTURE))) done(performance.now() - start);
    }),
  );
  component.update("Prose.\n\n$$\\int_0^1 x^2\\,dx = \\frac{1}{3}$$\n\nMore prose.", true);
  component.render();
  return { "until it is drawn, ms": round(await shown) };
}

async function typing({ field }) {
  const part = [
    [
      "## A heading with a **bold** word",
      "",
      "Text with *emphasis*, [a link](https://example.com/a) and `code` that goes on",
    ],
    [
      "until its row ends, then $x_i$ and some more, 中文**加粗**的内容。",
      "",
      "1. an item",
      "2. with `code`",
      "   - and one in it",
    ],
    ["- [ ] a task", ""],
  ].flat();
  const editor = await field(Array.from({ length: 200 }, (_, index) => part[index % part.length]).join("\n"));
  const press = (key) => {
    const start = performance.now();
    editor.handleInput(key);
    editor.render(WIDTH);
    return performance.now() - start;
  };
  const times = (count, key) => {
    const all = Array.from({ length: count }, (_, index) => press(key(index))).sort((a, b) => a - b);
    return (share) => Math.round(all[Math.floor(all.length * share)] * 100) / 100;
  };
  times(100, () => "\x1b[A");
  const typed = times(400, (index) => "a word "[index % 7]);
  const moved = times(400, (index) => (index % 9 ? "\x1b[C" : "\x1b[A"));
  const broken = times(60, (index) => (index % 2 ? "x" : "\n"));
  return {
    "a character, ms": typed(0.5),
    "95 of 100 characters, ms": typed(0.95),
    "95 of 100 steps, ms": moved(0.95),
    "95 of 100 new lines, ms": broken(0.95),
  };
}

async function stream({ answer }) {
  const text = answers()(24_000);
  const component = answer("");
  const times = [];
  for (let end = 24; end < text.length + 24; end += 24) {
    const start = performance.now();
    component.update(text.slice(0, end), end < text.length);
    component.render();
    times.push(performance.now() - start);
    await turn();
  }
  times.sort((a, b) => a - b);
  return {
    "all pieces, ms": round(times.reduce((sum, ms) => sum + ms, 0)),
    "95 of 100 pieces, ms": round(times[Math.floor(times.length * 0.95)]),
    "slowest piece, ms": round(times.at(-1)),
  };
}

async function history({ answer, repaint, math, show, onDraw }) {
  const next = answers();
  const components = Array.from({ length: 300 }, () => answer(next(2500)));
  const draw = (width) => {
    const start = performance.now();
    // Fullscreen draws the whole transcript but uploads only the last screen of images.
    let rows;
    for (const component of components) rows = component.render(width);
    show(rows);
    return round(performance.now() - start);
  };
  // The first pass has only text previews. Time the next change after the worker's final repaint, not before it.
  const settle = (width) => {
    if (!math?.status().pending) return;
    return new Promise((done, reject) => {
      const timer = setTimeout(() => reject(new Error("Formula pictures did not settle")), 25_000);
      onDraw(() => {
        draw(width);
        if (math.status().pending) return;
        clearTimeout(timer);
        onDraw(() => {});
        done();
      });
    });
  };
  const first = draw(WIDTH);
  await settle(WIDTH);
  const resized = draw(WIDTH - 6);
  await settle(WIDTH - 6);
  repaint();
  for (const component of components) component.invalidate();
  return { "first drawing, ms": first, "after a resize, ms": resized, "after a new theme, ms": draw(WIDTH - 6) };
}

async function resume({ answer, math, onDraw }) {
  const next = answers();
  const components = Array.from({ length: 60 }, () => answer(next(4000)));
  let busy = 0;
  let drawings = 0;
  const draw = () => {
    const start = performance.now();
    for (const component of components) component.render();
    busy += performance.now() - start;
    drawings++;
  };
  onDraw(draw);
  const start = performance.now();
  draw();
  let settled = start;
  for (let done = -1; performance.now() - settled < QUIET_MS; await pause(5)) {
    const { completed, pending } = math.status();
    if (completed === done && !pending) continue;
    done = completed;
    settled = performance.now();
  }
  return {
    "until all are pictures, ms": round(settled - start),
    "main thread busy, ms": round(busy),
    drawings,
    formulas: math.status().completed,
    "memory, MB": Math.round(process.memoryUsage().rss / 1e6),
  };
}

function measure(name, plugin, native) {
  const child = spawnSync(
    process.execPath,
    [
      `--import=${new URL("../../../scripts/pi/register.mjs", import.meta.url).href}`,
      fileURLToPath(import.meta.url),
      "--measure",
      name,
      "--plugin",
      plugin,
      ...(native ? ["--native"] : []),
    ],
    { encoding: "utf8", timeout: 60_000 },
  );
  if (child.error) throw child.error;
  if (child.status !== 0) throw new Error(`${name}: ${child.stderr.slice(-2000)}`);
  return JSON.parse(child.stdout);
}

/** The middle of three runs for every number: a single one says more about the machine than about the code. */
function middle(runs) {
  return Object.fromEntries(
    Object.keys(runs[0]).map((key) => [key, runs.map((run) => run[key]).sort((a, b) => a - b)[runs.length >> 1]]),
  );
}

const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args.splice(args.indexOf(name), 2)[1] : undefined);
const flag = (name) => args.includes(name) && Boolean(args.splice(args.indexOf(name), 1));
const one = option("--measure");
const plugin = resolve(option("--plugin") ?? HERE);
const native = flag("--native");
if (one) {
  if (MEASUREMENTS[one].viewer) {
    const { benchmarkViewer } = await import("./benchmark-viewer.mjs");
    console.log(JSON.stringify(await benchmarkViewer(plugin, one)));
  } else {
    const current = await session(plugin, native);
    try {
      console.log(JSON.stringify(await MEASUREMENTS[one].run(current)));
    } finally {
      await current.close();
    }
  }
} else {
  const json = flag("--json");
  const unknown = args.filter((name) => !MEASUREMENTS[name]);
  if (unknown.length)
    throw new Error(`No measurement ${unknown.join(", ")}. There are: ${Object.keys(MEASUREMENTS).join(", ")}.`);
  const report = {};
  for (const name of args.length ? args : Object.keys(MEASUREMENTS)) {
    const three = (alone) => middle([1, 2, 3].map(() => measure(name, plugin, alone)));
    report[name] = { plugin: three(false), ...(MEASUREMENTS[name].native ? { pi: three(true) } : {}) };
    if (json) continue;
    console.log(`${name}: ${MEASUREMENTS[name].about}`);
    for (const [key, value] of Object.entries(report[name].plugin)) {
      const alone = report[name].pi?.[key];
      console.log(
        `  ${key.padEnd(28)} ${String(value).padStart(8)}${alone === undefined ? "" : `   Pi alone ${alone}, ${(value / alone).toFixed(2)} times`}`,
      );
    }
  }
  if (json) console.log(JSON.stringify(report, null, 2));
}
