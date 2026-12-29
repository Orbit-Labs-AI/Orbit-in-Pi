import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { stripVTControlCharacters as strip } from "node:util";
import { reportOf } from "../../src/app/status-report.ts";
import { showStatus } from "../../src/app/status-screen.ts";
import { MathCache } from "../../src/pictures/math-cache.ts";
import { terminalReport } from "../../src/terminal/terminal.ts";
import { tui, sdkFile } from "../support/host.mjs";
import { renderedCells } from "../support/terminal.mjs";
import { Terminal } from "../support/viewer.mjs";

const { KeybindingsManager } = await import(sdkFile("core/keybindings.js").href);
const themes = await import(sdkFile("modes/interactive/theme/theme.js").href);
const dark = themes.getThemeByName("dark");
const light = themes.getThemeByName("light");
const plain = (lines) => lines.map(strip).join("\n");
const keys = { up: "\x1b[A", down: "\x1b[B", pageDown: "\x1b[6~", pageUp: "\x1b[5~", home: "\x1b[H", end: "\x1b[F" };

function report(overrides = {}) {
  return terminalReport({
    env: { TERM_PROGRAM: "Ghostty" },
    protocol: "kitty",
    placeholders: true,
    cell: { widthPx: 9, heightPx: 18 },
    showImages: true,
    fullscreen: false,
    ...overrides,
  });
}

/** A snapshot from a terminal that supports images, unless a case says otherwise. */
function state({ settings = {}, renderer = {}, ...rest } = {}) {
  const snapshot = {
    pi: "1.11.0",
    mode: "regular",
    enabled: true,
    showImages: true,
    terminal: report(),
    viewer: "window · Pi is not fullscreen",
    folder: "/agent/pi-rich-content",
    settings: {
      math: "auto",
      prompt: true,
      input: "rich",
      assist: true,
      dock: false,
      paste: true,
      sendImages: true,
      compress: "balanced",
      artifacts: true,
      artifactsOpen: "side",
      changed: 0,
      warnings: [],
      ...settings,
    },
    attachments: { images: 0, files: 0, bytes: 0 },
    renderer:
      renderer === null
        ? undefined
        : {
            math: new MathCache(() => {}).status(),
            inputReady: true,
            images: { images: 0, bytes: 0, sent: 0, past: 0 },
            thumbnails: { completed: 0, pending: 0, failures: 0 },
            ...renderer,
          },
    ...rest,
  };
  return reportOf(snapshot);
}
function fixture(initial = state(), bindings = {}) {
  let current = initial;
  let theme = dark;
  let closes = 0;
  let repaints = 0;
  let reads = 0;
  const host = {
    terminal: { columns: 86, rows: 40 },
    requestRender() {
      repaints++;
    },
  };
  let screen;
  void showStatus(
    {
      get theme() {
        return theme;
      },
      async custom(build) {
        screen = build(host, theme, new KeybindingsManager(bindings), () => closes++);
      },
    },
    () => {
      reads++;
      return current;
    },
  );
  return {
    host,
    screen,
    setState(value) {
      current = value;
    },
    setTheme(value) {
      theme = value;
    },
    get closes() {
      return closes;
    },
    get repaints() {
      return repaints;
    },
    get reads() {
      return reads;
    },
  };
}

function allText(screen, width = 86) {
  screen.handleInput(keys.home);
  const pages = [];
  for (let i = 0; i < 100; i++) {
    const text = plain(screen.render(width));
    if (text === pages.at(-1)) break;
    pages.push(text);
    screen.handleInput(keys.pageDown);
  }
  screen.handleInput(keys.home);
  return pages.join("\n");
}

test("compact summary groups real rendering, terminal capability, preferences and useful commands", () => {
  const f = fixture();
  f.host.terminal.rows = 24;
  const lines = f.screen.render(80);
  const text = plain(lines);
  assert.ok(lines.length <= 24, "the normal summary fits a standard 80x24 terminal");
  for (const heading of ["Overview", "Terminal & capability", "Preferences", "Commands · after closing"])
    assert.ok(text.includes(heading));
  assert.match(text, /Renderer\s+On · Pi Rich Content/);
  assert.match(text, /Math now\s+Images when ready · inline \+ display/);
  assert.match(text, /Pending or unsupported formulas retain text/);
  assert.match(text, /Ghostty · regular TUI/);
  assert.match(text, /Viewer\s+window · Pi is not fullscreen/);
  assert.match(text, /Pi images\s+On · terminal.showImages/);
  assert.match(text, /Attachments\s+On · sends image data, compression balanced/);
  assert.match(text, /\/rich settings/);
  assert.match(text, /\/rich demo math/);
  assert.match(text, /d diagnostics/);
  assert.doesNotMatch(text, /Formulas · local worker|Last job|Completed|Failed jobs/);
  assert.equal(f.reads, 1);
});

test("in Rex the summary says what becomes of the viewer after a restart, and what would change that", () => {
  const says = "A shell keeps the viewer's place until Pi is back";
  const f = fixture(state({ restart: { trusted: false, says } }));
  f.host.terminal.rows = 24;
  const lines = f.screen.render(80);
  assert.ok(lines.length <= 24, "also in a standard terminal");
  assert.match(
    plain(f.screen.render(120)),
    /Restart\s+A shell keeps the viewer's place until Pi is back · \/rich setup rex/,
  );
  const trusted = fixture(state({ restart: { trusted: true, says: "Rex brings the viewer's pane back" } }));
  assert.match(plain(trusted.screen.render(120)), /Restart\s+Rex brings the viewer's pane back *$/m);
  assert.doesNotMatch(plain(fixture().screen.render(120)), /Restart/);
});

test("status explains native or text math instead of advertising pictures when rendering cannot use them", () => {
  for (const [overrides, reason] of [
    [{ enabled: false }, /Rich Content is off/],
    [{ renderer: null, problem: "Unsupported Pi API." }, /Unsupported Pi API/],
    [{ settings: { math: "text" } }, /explicitly selected/],
    [{ showImages: false }, /Pi images are off/],
    [{ renderer: { math: { disposed: true } } }, /worker is unavailable/],
    [{ renderer: { math: { disabled: true } } }, /cached images may remain/],
  ]) {
    const text = allText(fixture(state(overrides)).screen);
    assert.match(text, reason);
    assert.doesNotMatch(text, /Math now\s+Images/);
  }
});
test("diagnostics distinguish zero, unmeasured and unavailable, with draft totals and changed preferences", () => {
  const screen = fixture(state({ attachments: { images: 2, files: 1, bytes: 4096 }, settings: { changed: 2 } })).screen;
  screen.handleInput("d");
  const text = allText(screen);
  assert.match(text, /Completed\s+0/);
  assert.match(text, /Last job\s+Not measured/);
  assert.match(text, /2 images · 1 file · 4 KB/);
  assert.match(text, /2 changed from defaults/);
  const unavailable = fixture(state({ renderer: null })).screen;
  unavailable.handleInput("d");
  assert.match(allText(unavailable), /Completed\s+Unavailable/);
});
test("terminal fallbacks explain Apple Terminal, tmux, unknown detection and fullscreen iTerm2", () => {
  for (const [input, reason] of [
    [{ env: { TERM_PROGRAM: "Apple_Terminal" }, protocol: null }, /Apple Terminal has no image protocol/],
    [{ env: { TERM_PROGRAM: "Ghostty", TMUX: "fixture" } }, /under tmux\/screen/],
    [{ env: { TERM_PROGRAM: "Unknown" }, protocol: null }, /did not detect/],
    [{ env: { TERM_PROGRAM: "iTerm.app" }, protocol: "iterm2", fullscreen: true }, /fullscreen/],
  ]) {
    const text = allText(fixture(state({ terminal: report(input) })).screen);
    assert.match(text, /Math now\s+Text only/);
    assert.match(text, reason);
    assert.match(text, /Capability\s+Text only on this terminal path/);
  }
  for (const protocol of ["kitty", "iterm2"]) {
    const text = allText(fixture(state({ terminal: report({ protocol, placeholders: false }) })).screen);
    assert.match(text, /Math now\s+Images when ready · display blocks only/);
    assert.match(text, /inline\/nested math uses text/);
  }
});

test("formulas that made room for newer ones are counted where the math is described", () => {
  const f = fixture(state({ renderer: { images: { images: 900, bytes: 2048, sent: 640, past: 31 } } }));
  assert.match(plain(f.screen.render(86)), /Math now\s+Images when ready · the oldest 31 as text/);
  f.screen.handleInput("d");
  assert.match(allText(f.screen), /In terminal\s+640/);
  assert.match(allText(f.screen), /As text\s+31/);
});

test("Unicode widths, unbroken values, control data, resize and very short terminals stay bounded", () => {
  const f = fixture(
    state({
      renderer: null,
      problem: "Synthetic 中文 e\u0301 👩‍💻 " + "界".repeat(120) + "\x1b[2J\x1b]0;do-not-set-title\x07\nnext",
      terminal: { ...report(), program: "终端 🧪 e\u0301\t\x1b[31mSynthetic\x1b[0m" },
    }),
  );
  for (const details of [false, true]) {
    if (details) f.screen.handleInput("d");
    for (const width of [0, 1, 2, 8, 17, 20, 32, 50, 80, 120]) {
      for (const height of [1, 2, 3, 6, 7, 12, 24, 50]) {
        f.host.terminal.rows = height;
        f.screen.handleInput(keys.end);
        f.screen.invalidate();
        const lines = f.screen.render(width);
        assert.ok(lines.length <= height, `height ${height}, width ${width}`);
        assert.ok(
          lines.every((line) => tui.visibleWidth(line) <= width),
          `width ${width}`,
        );
        assert.ok(lines.every((line) => !line.includes("\n") && !line.includes("\t")));
        assert.doesNotMatch(lines.join(""), /\x1b\[2J|\x1b\]0;|\x1b_G|\u{10eeee}/u);
      }
    }
  }
  f.host.terminal.rows = 40;
  assert.match(allText(f.screen), /Synthetic 中文 é 👩‍💻/);
});

test("status at 32 columns offers diagnostics, scrolling and a way out without a keyboard", () => {
  const f = fixture(state({ problem: "Start " + "detail ".repeat(360) + "last detail", renderer: null }));
  f.host.terminal.columns = 32;
  f.host.terminal.rows = 10;
  const draw = () => f.screen.render(32).map(strip);
  const tap = (label) => {
    const lines = draw();
    const y = lines.findIndex((row) => row.includes(label));
    assert.notEqual(y, -1, label + " in " + lines.join("\n"));
    const at = { button: "left", y, x: lines[y].indexOf(label) };
    f.screen.handleMouse({ ...at, type: "press" });
    assert.ok(f.screen.handleMouse({ ...at, type: "click" }).handled);
  };
  tap("diagnostics");
  assert.match(draw()[0], /Diagnostics/);
  const top = draw().join("\n");
  tap("PgDn");
  assert.notEqual(draw().join("\n"), top);
  tap("PgUp");
  assert.equal(draw().join("\n"), top);
  assert.match(allText(f.screen, 32).replaceAll(/\s/g, ""), /lastdetail/);
  tap("close");
  assert.equal(f.closes, 1);
});

test("navigation, detail reset, custom keybindings and close/disposal use the host callbacks", () => {
  const f = fixture(state(), { "tui.select.cancel": "ctrl+x", "tui.select.up": "k", "tui.select.down": "j" });
  f.host.terminal.rows = 10;
  const top = plain(f.screen.render(80));
  assert.match(top, /ctrl\+x close/);
  assert.match(top, /k\/j scroll/);
  f.screen.handleInput("j");
  assert.notEqual(plain(f.screen.render(80)), top);
  f.screen.handleInput("k");
  assert.equal(plain(f.screen.render(80)), top);
  f.screen.handleInput(keys.pageDown);
  assert.notEqual(plain(f.screen.render(80)), top);
  f.screen.handleInput(keys.pageUp);
  assert.equal(plain(f.screen.render(80)), top);
  f.screen.handleInput(keys.end);
  assert.match(plain(f.screen.render(80)), /demo math/);
  f.screen.handleInput("d");
  assert.match(plain(f.screen.render(80)), /Runtime/);
  f.screen.handleInput("d");
  assert.equal(plain(f.screen.render(80)), top);
  f.screen.handleInput("ignored");
  assert.equal(f.closes, 0);
  assert.ok(f.repaints > 0);
  f.screen.handleInput("\x18");
  f.screen.handleInput("q");
  assert.equal(f.closes, 1, "completion is idempotent");
  const before = f.repaints;
  f.screen.dispose();
  f.screen.handleInput("d");
  assert.equal(f.repaints, before);
  for (const key of ["\x1b", "\x03", "\r", "q", "\x1b[113u"]) {
    const fresh = fixture();
    fresh.screen.handleInput(key);
    assert.equal(fresh.closes, 1, JSON.stringify(key));
  }
});

test("status uses Pi's normal panel background and honors changes of theme", async () => {
  const f = fixture();
  const first = f.screen.render(80);
  const cells = await renderedCells(first, 80);
  assert.ok(cells.every((row) => row.every((cell) => cell.bgDefault)));
  assert.notEqual(cells[1][2].fg, cells[2][2].fg, "section headings and secondary labels use distinct theme roles");
  f.setTheme(light);
  f.screen.invalidate();
  const next = f.screen.render(80);
  assert.equal(plain(first), plain(next));
  assert.notDeepEqual(first, next);
  const lightCells = await renderedCells(next, 80);
  assert.notEqual(lightCells[2][2].fg, cells[2][2].fg);
  assert.ok(lightCells.every((row) => row.every((cell) => cell.bgDefault)));
});

for (const mode of ["regular", "fullscreen"]) {
  test(`actual Pi ${mode} overlay survives resize, owns input, and restores focus after close`, (t) => {
    const oldCaps = tui.getCapabilities();
    tui.setCapabilities({ images: null, trueColor: true, hyperlinks: false });
    const terminal = new Terminal();
    const host =
      mode === "regular"
        ? new tui.TuiMainScreen(terminal, false, tmpdir())
        : new tui.TuiAltScreen(terminal, false, tmpdir());
    let underlyingInputs = 0;
    const underlying = {
      render: () => ["Underlying transcript"],
      invalidate() {},
      handleInput() {
        underlyingInputs++;
      },
    };
    host.addChild(underlying);
    host.setFocus(underlying);
    host.start();
    let handle;
    let closes = 0;
    void showStatus(
      {
        theme: dark,
        async custom(build, { overlayOptions }) {
          const screen = build(host, dark, new KeybindingsManager(), () => {
            closes++;
            handle.hide();
            screen.dispose();
          });
          handle = host.showOverlay(screen, overlayOptions);
        },
      },
      () => state({ mode }),
    );
    t.after(() => {
      host.stop();
      tui.setCapabilities(oldCaps);
    });
    host.renderNow(true);
    assert.equal(handle.isFocused(), true);
    assert.match(terminal.writes.join(""), /Rich Content/);
    terminal.input("d");
    host.renderNow();
    assert.equal(underlyingInputs, 0);
    assert.match(terminal.writes.join(""), /Diagnostics/);
    for (const [columns, rows] of [
      [32, 8],
      [20, 3],
      [100, 40],
      [50, 15],
    ]) {
      terminal.columns = columns;
      terminal.rows = rows;
      terminal.resize();
      host.invalidate();
      host.renderNow(true);
      const bounds = handle.getBounds();
      assert.equal(bounds.width, columns);
      assert.equal(bounds.row + bounds.height, rows);
      terminal.input(keys.pageDown);
      host.renderNow();
      assert.equal(handle.isFocused(), true);
    }
    terminal.input("\x1b");
    host.renderNow();
    assert.equal(closes, 1);
    assert.equal(host.hasOverlay(), false);
    terminal.input("x");
    assert.equal(underlyingInputs, 1);
  });
}
