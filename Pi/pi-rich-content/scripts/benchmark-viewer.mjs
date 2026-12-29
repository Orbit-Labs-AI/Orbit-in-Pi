import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { constants, inflateSync } from "node:zlib";
import { until } from "../../../scripts/pi/testkit/wait.mjs";
import { sdk, tui } from "../test/support/host.mjs";
import { word, workbook } from "../test/support/ooxml.mjs";
import { writePdf } from "../test/support/pdf.mjs";
import { sessionScope } from "../test/support/scope.mjs";
import { capabilities, dark, PLACEHOLDER, Terminal } from "../test/support/viewer.mjs";

const round = (n) => Math.round(n * 10) / 10;
const rows = (count, make) => Array.from({ length: count }, (_, index) => make(index + 1));
const files = {
  html: "<!doctype html><h1>First chapter</h1><p>A short page beside the chat.</p>",
  pdf: undefined,
  docx: word(rows(250, (n) => `<w:p><w:r><w:t>First chapter, paragraph ${n}</w:t></w:r></w:p>`).join("")),
  xlsx: workbook(
    rows(
      500,
      (n) =>
        `<row r="${n}"><c r="A${n}" t="inlineStr"><is><t>First chapter</t></is></c><c r="B${n}"><v>${n}</v></c><c r="C${n}"><v>3</v></c></row>`,
    ).join(""),
  ),
};

// The first pixel records the input number in red and the scroll offset in green. A scroll handler would
// paint a frame after the compositor already moved the page. Read the moving strip itself instead.
const scrollable = `<!doctype html><style>body{font:16px system-ui;margin:20px}aside,nav{position:absolute;inset:0 auto auto 0;width:16px}aside{position:fixed;height:16px;background:black;mix-blend-mode:screen}i{height:20px;display:block}</style>
<nav>${rows(120, (n) => `<i style="background:rgb(0,${n - 1},0)"></i>`).join("")}</nav><aside></aside><h1>First chapter</h1>${rows(500, (n) => `<p>Order ${n} · Sales and inventory</p>`).join("")}
<script>let n=0;const mark=()=>document.querySelector('aside').style.background='rgb('+(++n%256)+',0,0)';
let dragged=false;
addEventListener('mousedown',()=>{dragged=false});
addEventListener('mousemove',e=>{if(e.buttons&&!dragged){dragged=true;mark()}});
addEventListener('click',()=>{if(!dragged)mark()});
addEventListener('keydown',mark);</script>`;

function marker({ png }) {
  // At the first pixel, every PNG row filter predicts zero.
  const start = png.indexOf("IDAT") + 4;
  return inflateSync(png.subarray(start, start + png.readUInt32BE(start - 8)), {
    finishFlush: constants.Z_SYNC_FLUSH,
  }).subarray(1, 3);
}

class Monitor extends Terminal {
  columns = 160;
  rows = 40;
  cells = 0;
  frames = [];

  write(data) {
    const at = performance.now();
    const command = /\x1b_Ga=([qT]),([^;]+);/.exec(data);
    if (command) {
      const { 1: action, 2: controls } = command;
      const payload = Buffer.from(
        [...data.matchAll(/;([a-zA-Z0-9+/=]+)\x1b\\/g)].map((match) => match[1]).join(""),
        "base64",
      );
      const file = controls.includes("t=f");
      const png = file ? readFileSync(payload.toString()) : payload;
      if (file) {
        const [, id] = /(?:^|,)i=(\d+)/.exec(controls);
        queueMicrotask(() => this.input(`\x1b_Gi=${id};OK\x1b\\`));
      }
      if (action === "T") this.frames.push({ png, at, bytes: Buffer.byteLength(data) });
    }
    if (!this.cells && data.includes(PLACEHOLDER)) this.cells = at;
  }
}

async function open(viewer, terminal, file) {
  terminal.cells = 0;
  terminal.frames.length = 0;
  const start = performance.now();
  await viewer.openFile(file);
  await until(() => terminal.cells && terminal.frames.length, "the picture and its cells", { timeoutMs: 15_000 });
  const report = await viewer.present({ file, title: "Report" }, { picture: false });
  if (!report.text?.includes("First chapter")) throw new Error(`${file}: ${JSON.stringify(report)}`);
  // Time the *first* appearance of the settled frame, not the opening card, a blank canvas or this settling interval.
  await pause(250);
  const { frames } = terminal;
  const complete = frames.find(({ png }) => png.equals(frames.at(-1).png));
  return round(Math.max(terminal.cells, complete.at) - start);
}

const WHEEL = "\x1b[<65;120;20M";
const bytes = (frames) => frames.reduce((sum, frame) => sum + frame.bytes, 0);

async function scroll(terminal, offset) {
  terminal.frames.length = 0;
  const start = performance.now();
  let last = start;
  for (let i = 0; i < 90; i++) {
    last = performance.now();
    terminal.input(WHEEL);
    await pause(Math.max(0, start + ((i + 1) * 1000) / 60 - performance.now()));
  }
  const end = performance.now();
  const duration = (end - start) / 1000;
  const moving = terminal.frames.slice();
  await pause(650);
  if (!moving.length) throw new Error("The document did not scroll.");
  const final = offset === undefined ? undefined : terminal.frames.find((frame) => marker(frame)[1] === offset + 90);
  if (offset !== undefined && !final) throw new Error("The last scroll offset did not reach the terminal.");
  return {
    "scrolling frames/s": round(moving.length / duration),
    "scrolling terminal bytes/s": round(bytes(moving) / duration),
    "scrolling PNG bytes/s": round(moving.reduce((sum, frame) => sum + frame.png.length, 0) / duration),
    ...(final && { "last wheel to final offset, ms": round(final.at - last) }),
  };
}

async function interact(terminal, chrome) {
  const sample = async () => (await chrome.call("SystemInfo.getProcessInfo")).processInfo;
  // Exclude Chrome finishing startup from the idle interval.
  await pause(3000);
  const before = await sample();
  const count = terminal.frames.length;
  const cpu = process.cpuUsage();
  const start = performance.now();
  await pause(3000);
  const seconds = (performance.now() - start) / 1000;
  const { user, system } = process.cpuUsage(cpu);
  const idle = terminal.frames.slice(count);
  const after = await sample();
  const chromeTime = after.reduce(
    (sum, p) => sum + p.cpuTime - (before.find(({ id }) => id === p.id)?.cpuTime ?? 0),
    0,
  );
  const pids = [process.pid, ...after.map(({ id }) => id)];
  const rss = execFileSync("ps", ["-p", pids.join(","), "-o", "rss="], { encoding: "utf8" })
    .trim()
    .split(/\s+/)
    .reduce((sum, n) => sum + Number(n), 0);
  const press = "\x1b[<0;120;20M",
    release = "\x1b[<0;120;20m";
  let expected = 0,
    offset = 0;
  async function response(...inputs) {
    if (inputs[0] === WHEEL) offset++;
    else expected++;
    const from = terminal.frames.length;
    const sent = performance.now();
    for (const input of inputs) terminal.input(input);
    const match = await until(
      () =>
        terminal.frames.slice(from).find((frame) => {
          const [action, row] = marker(frame);
          return action === expected && row === offset;
        }),
      `marker ${expected} after ${JSON.stringify(inputs)}`,
      { everyMs: 2 },
    );
    return match.at - sent;
  }
  const keys = [],
    wheels = [],
    clicks = [],
    drags = [];
  for (let i = 0; i < 7; i++) {
    clicks.push(await response(press, release));
    keys.push(await response("x"));
    wheels.push(await response(WHEEL));
    drags.push(await response(press, "\x1b[<32;125;22M"));
    terminal.input("\x1b[<0;125;22m");
  }
  const median = (times) => round(times.sort((a, b) => a - b)[times.length >> 1]);
  return {
    "idle frames/s": round(idle.length / seconds),
    "idle bytes/s": round(bytes(idle) / seconds),
    "idle plugin CPU, ms/s": round((user + system) / 1000 / seconds),
    "idle Chrome CPU, ms/s": round((chromeTime * 1000) / seconds),
    "total RSS, MB": round((rss * 1024) / 1e6),
    "key to frame, ms": median(keys),
    "wheel to frame, ms": median(wheels),
    "click to frame, ms": median(clicks),
    "drag to frame, ms": median(drags),
    "slowest input, ms": round(Math.max(...keys, ...wheels, ...clicks, ...drags)),
    ...(await scroll(terminal, offset)),
  };
}

export async function benchmarkViewer(plugin, name) {
  const load = (path) => import(pathToFileURL(join(plugin, path)).href);
  const [{ SessionViewer }, { Chrome }] = await Promise.all([
    load("src/viewer/session-viewer.ts"),
    load("src/browser/chrome.ts"),
  ]);
  // --plugin can point to a checkout from before the gallery and display were separated.
  const display = "src/viewer/terminal-display.ts";
  const TerminalDisplay = existsSync(join(plugin, display)) ? (await load(display)).TerminalDisplay : undefined;
  const panels = "src/pane/dock.ts";
  const Panel = existsSync(join(plugin, panels)) ? (await load(panels)).Panel : undefined;
  const launches = mock.method(Chrome, "launch");
  const cleanups = [];
  sdk.initTheme("dark", false);
  capabilities({ after: (fn) => cleanups.push(fn) });
  tui.setCellDimensions({ widthPx: 14, heightPx: 32 });
  const directory = mkdtempSync(join(tmpdir(), "rich-viewer-"));
  const terminal = new Monitor();
  const screen = new tui.TuiAltScreen(terminal, false, directory);
  const chat = new tui.ScrollView(new tui.Text("chat", 0, 0), { primary: true });
  screen.setLayoutRoot(new tui.VStack([{ component: chat, basis: 0, grow: 1 }]));
  screen.setFocus(chat);
  screen.start();
  const scope = sessionScope(directory, {
    screen,
    ui: { theme: dark, getEditorText: () => "" },
    settings: { "artifacts.libraries": false },
  });
  const times = {};
  try {
    for (const [extension, data] of Object.entries(name === "interaction" ? { html: scrollable } : files)) {
      if (name === "document-scroll" && extension === "html") continue;
      const viewer = new SessionViewer(
        scope,
        TerminalDisplay
          ? (chat) => new TerminalDisplay(scope, chat, () => {}, Panel && new Panel(scope))
          : { measure() {} },
      );

      try {
        const starts = launches.mock.callCount();
        for (const state of ["cold", "warm"]) {
          const file = join(directory, `${state}.${extension}`);
          if (extension === "pdf") writePdf(file, 8 << 20, 300);
          else writeFileSync(file, data);
          times[`${extension} ${state}, ms`] = await open(viewer, terminal, file);
          if (launches.mock.callCount() !== starts + 1) throw new Error("Expected one Chrome for both files.");
          if (name === "interaction") return await interact(terminal, await launches.mock.calls.at(-1).result);
          if (name === "document-scroll") {
            delete times[`${extension} ${state}, ms`];
            for (const [key, value] of Object.entries(await scroll(terminal))) times[`${extension} ${key}`] = value;
            break;
          }
          viewer.toggle();
        }
      } finally {
        await viewer.dispose();
      }
    }
    return times;
  } finally {
    screen.stop();
    launches.mock.restore();
    for (const restore of cleanups) restore();
    rmSync(directory, { recursive: true, force: true });
  }
}
