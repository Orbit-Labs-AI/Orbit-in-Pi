import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { readLines } from "../../../../scripts/pi/testkit/files.mjs";
import { textOf } from "../../../../scripts/pi/testkit/model.mjs";
import { FakeRex } from "../../../../scripts/pi/testkit/rex.mjs";
import { Terminal } from "../../../../scripts/pi/testkit/terminal.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { graphics, paste, piInRex, REX, richPi } from "../support/pi.mjs";
import { noisePng, plainPng } from "../support/visual-fixtures.mjs";

const TOGGLE = process.platform === "darwin" ? "\x1b[118;6u" : "\x1b[118;7u";
const DEAD = (terminal) => terminal.tmux("display-message", "-p", "-t", "pi:0.0", "#{pane_dead}").trim() === "1";
const answer = ({ messages }) => {
  const last = messages.at(-1);
  if (last.role === "tool") return "Choose in the page.";
  if (textOf(last).startsWith("From the artifact")) return "Choice received.";
  return {
    tool: "artifact",
    args: {
      title: "Plans",
      html: '<button style="position:fixed;inset:0;width:100%" onclick="artifact.send(\'B\')">B</button>',
    },
  };
};

async function idle(ui, tag) {
  ui.send("/fixture-idle " + tag);
  await ui.see("Fixture idle " + tag);
}

async function inRex(t, { respond = answer, open = "side", columns = 120, mode = "regular" } = {}) {
  const { pi, rex } = await piInRex(t, {
    env: { ...graphics, TERM_PROGRAM: "rex" },
    respond,
    files: { "pi-rich-content/config.json": { schema: 4, artifacts: { open, libraries: false } } },
  });
  const start = () => pi.terminal(t, { mode, columns, session: "work", args: ["--no-builtin-tools"] });
  const ui = start();
  await ui.see("Fixture ready");
  assert.equal(existsSync(pi.env.FAKE_REX_STATE), false, "no Rex command until there is an item to open");
  const launch = async (title = "Plans") => {
    const expected = columns < 96 ? "pi / Viewer" : "pi | Viewer";
    await ui.see(() => rex().picture === expected, expected, 6000);
    const { command } = Object.values(rex().state.programs).at(-1);
    const pane = Terminal.start(t, { command, env: pi.env, cwd: pi.project, columns: 90, rows: 36 });
    await pane.see(
      (view) =>
        view.split("\n")[0].includes(title) &&
        view.includes("Close") &&
        (title.endsWith(".png") || view.includes("\u{10eeee}")),
      "a real picture in the second terminal",
      9000,
    );
    assert.equal(existsSync(dirname(command.at(-4))), false, "nothing else can attach after the handshake");
    return pane;
  };
  return { ui, pi, rex, launch, start };
}

test(
  "a real pane can zoom a long photo, hide during decoding and reopen the same item",
  { timeout: 40000 },
  async (t) => {
    const { ui, pi, launch, rex } = await inRex(t, { mode: "fullscreen", columns: 180 });
    const file = join(pi.project, "strip.png");
    writeFileSync(file, plainPng(50000, 20));
    pi.model.respond = () => "See [the strip](file://" + file + ") here.";
    ui.send("Photo");
    await ui.see("the strip");
    await idle(ui, "photo");
    ui.clickOn("the strip");
    const pane = await launch("strip.png");
    pane.type("1");
    await pane.see(/100%/, "the camera uses the original width");
    ui.type(TOGGLE);
    await until(() => rex().picture === "pi" && !DEAD(pane), "the viewer detached");
    await pane.see((view) => !view.includes("Close"), "the hidden viewer unmounted");
    ui.type(TOGGLE);
    await until(() => rex().picture === "pi | Viewer", "the pane returned");
    await pane.see(/strip\.png .* 100%/, "the selected photo returned at the same scale");
    pane.type("0");
    await pane.see(/strip\.png .* [1-5]%/, "the real width still controls Fit");
    pane.type("q");
    await until(() => DEAD(pane), "the decoder does not keep the pane alive");
  },
);

test(
  "in regular Pi a Rex pane shows a live artifact, sends to this chat across reload and stays closed until reopened",
  { timeout: 60_000 },
  async (t) => {
    const { ui, pi, rex, launch } = await inRex(t);
    ui.send("Compare.");
    const pane = await launch();
    await ui.see("Choose in the page.");
    assert.deepEqual(rex().shares, { pi: 0.5, Viewer: 0.5 });
    assert.equal(rex().state.focused, FakeRex.PI);
    assert.doesNotMatch(ui.screen, /Plans .*Close/);
    await pane.see(/Click to type in the page/, "the keyboard is in the chat");
    pane.type("\x1b[I");
    await pane.see(/Keys go to the page · Esc back to the chat/, "the terminal gave the pane the keyboard");
    pane.type("\x1b[O");
    await pane.see(/Click to type in the page/);
    const result = textOf(pi.model.requests[1].messages.at(-1));
    assert.match(result, /beside the chat/);
    assert.match(result, /No errors/);
    await ui.see(
      () => textOf(pi.session("work").at(-1)?.message ?? {}) === "Choose in the page.",
      "the answer completed before reload",
    );
    await idle(ui, "first");
    ui.send("/reload");
    await ui.see("load 2", "the reloaded session has installed its commands");
    assert.equal(Object.keys(rex().state.programs).length, 1);
    pane.click(20, 10);
    await ui.see("Choice received.");
    await idle(ui, "choice");
    assert.equal(textOf(pi.model.requests.at(-1).messages.at(-1)), "From the artifact “Plans”:\n\nB");
    ui.send("/rich view");
    await until(() => rex().state.focused === rex().panes[0], "a command focuses the existing viewer");
    pane.key("Escape");
    await until(() => rex().state.focused === FakeRex.PI, "Esc returns the keyboard to the chat");
    assert.match(pane.screen, /Plans .*Close/);
    pane.key("q");
    await until(
      () => DEAD(pane),
      () => "the pane closes\n" + pane.screen.slice(0, 500),
    );
    await until(
      () => rex().picture === "pi",
      () =>
        "the split closes: " + rex().picture + JSON.stringify(readLines(pi.env.FAKE_REX_LOG).map((a) => a.slice(0, 3))),
    );
    ui.send("/reload");
    await ui.see("load 3");
    const before = pi.model.requests.length;
    ui.send("Compare again.");
    await ui.see(() => pi.model.requests.length >= before + 2, "another artifact still gets a report");
    assert.match(textOf(pi.model.requests.at(-1).messages.at(-1)), /The page is ready.*No errors/s);
    assert.equal(rex().picture, "pi", "a tool call does not reopen a dismissed split");
    await idle(ui, "again");
    ui.send("/rich status");
    await ui.see(/Viewer\s+pane · Rex split/);
    assert.equal(Object.keys(rex().state.programs).length, 1);
    ui.key("Escape");
    await ui.see((view) => !view.includes("Pi Rich Content · Status"), "status closes");
    ui.send("/rich view");
    const again = await launch();
    await ui.exit();
    await until(() => DEAD(again) && rex().picture === "pi", "the viewer ended with Pi");
  },
);

test(
  "the shortcut puts the form away across reload, then brings back the same entries and position",
  { timeout: 45000 },
  async (t) => {
    const respond = ({ messages }) => {
      const last = messages.at(-1);
      if (last.role === "tool") return "Please fill in.";
      if (textOf(last).startsWith("From the artifact")) return "Received the form.";
      return {
        tool: "artifact",
        args: {
          title: "Plans",
          html: `<body style="height:3000px">
      <input id=box style="position:fixed;inset:0;width:100%">
      <script>
      let freezes=0;
      document.addEventListener('freeze',()=>freezes++);
      box.oninput=()=>{scrollTo(0,500);alert("Typed "+box.value)};
      box.onkeydown=e=>{if(e.key==="Enter")artifact.send([box.value,scrollY,freezes].join(":"))};
      </script>`,
        },
      };
    };
    const { ui, pi, rex, launch } = await inRex(t, { respond });
    ui.send("Choose.");
    const pane = await launch();
    await ui.see("Please fill in.");
    await idle(ui, "before");
    const block = rex().panes[0];
    pane.click(20, 10);
    pane.type("a");
    await pane.see("Typed a");
    // Rex gives a pane the keyboard with the click; this one only hears of commands.
    writeFileSync(pi.env.FAKE_REX_STATE, JSON.stringify({ ...rex().state, focused: block }));
    pane.type(TOGGLE);
    await until(() => rex().state.detached?.includes(block), "hidden, not ended");
    assert.equal(rex().picture, "pi");
    assert.equal(DEAD(pane), false);
    ui.send("/reload");
    await ui.see("load 2");
    assert.equal(rex().picture, "pi");
    ui.type(TOGGLE);
    await until(() => rex().panes[0] === block && rex().state.focused === block, "the same pane is back");
    await pane.see((view) => view.includes("Plans") && view.includes("\u{10eeee}"), "the page has returned");
    pane.key("Enter");
    await ui.see("Received the form.");
    assert.match(textOf(pi.model.requests.at(-1).messages.at(-1)), /a:500:1$/);
    assert.equal(Object.keys(rex().state.programs).length, 1);
    await idle(ui, "after");
    ui.type(TOGGLE);
    await until(() => rex().picture === "pi", "away again");
    await ui.exit();
    await until(() => DEAD(pane) && !rex().state.detached.length, "quitting also closes a detached viewer");
  },
);

test(
  "drawing a resumed artifact never starts the viewer; an already open pane follows Pi's theme",
  { timeout: 45000 },
  async (t) => {
    const { ui, pi, launch, rex, start } = await inRex(t);
    ui.send("Choose.");
    const pane = await launch();
    await ui.see(
      () => textOf(pi.session("work").at(-1)?.message ?? {}) === "Choose in the page.",
      "the answer is committed",
    );
    await idle(ui, "before-theme");
    const bar = () => pane.ansi.split("\n")[0];
    const dark = bar();
    assert.match(dark, /Plans/);
    ui.send("/fixture-light");
    await ui.see("Theme now light");
    await pane.see(() => bar() !== dark && bar().includes("Plans"), "the pane updated the colors");
    await ui.exit();
    await until(() => DEAD(pane) && rex().picture === "pi", "the viewer is gone");
    const before = readLines(pi.env.FAKE_REX_LOG).length;
    const resumed = start();
    await resumed.see("Choose in the page.");
    resumed.send("/rich status");
    await resumed.see("Pi Rich Content · Status");
    resumed.key("Escape");
    await resumed.see((view) => !view.includes("Pi Rich Content · Status"), "the transcript is visible");
    await resumed.exit();
    assert.equal(readLines(pi.env.FAKE_REX_LOG).length, before, "history and repaints do not call Rex");
  },
);

for (const open of ["side", "off"])
  test(
    "a new artifact waits when " +
      (open === "off" ? "automatic opening is disabled" : "the user is typing in the pane"),
    { timeout: 50000 },
    async (t) => {
      let n = 0;
      const respond = ({ messages }) =>
        messages.at(-1).role === "tool"
          ? "Shown " + ++n + "."
          : {
              tool: "artifact",
              args: {
                title: n ? "Second" : "First",
                html: "<input autofocus style='position:fixed;inset:0;width:100%'><button>Save</button>",
              },
            };
      const { ui, pi, launch } = await inRex(t, { respond, open });
      ui.send("One.");
      if (open === "off") {
        await ui.see("Shown 1.");
        await idle(ui, "first");
        ui.send("/rich view");
      }
      const pane = await launch("First");
      await ui.see("Shown 1.");
      if (open === "side") {
        await idle(ui, "first");
        pane.click(20, 10);
        pane.type("my question");
      }
      ui.send("Two.");
      await ui.see("Shown 2.");
      assert.match(textOf(pi.model.requests.at(-1).messages.at(-1)), /The page is ready.*No errors/s);
      assert.match(pane.rows[0], /First .*Close/);
      await idle(ui, "second");
      ui.send("/reload");
      await ui.see("load 2");
      pane.type(TOGGLE);
      await pane.see(/Second .*Close/, "the waiting page still takes priority after reload");
      await ui.exit();
    },
  );

test(
  "a clicked file stays through two reloads and a setting moves its next opening into Pi",
  { timeout: 45000 },
  async (t) => {
    const { ui, pi, launch, rex } = await inRex(t, { mode: "fullscreen", columns: 150 });
    const path = join(pi.project, "draft.html");
    writeFileSync(path, "<h1>First</h1>");
    pi.model.respond = () => "Read [draft](file://" + path + ").";
    ui.send("Show.");
    await ui.see("Read draft.");
    await idle(ui, "draft");
    ui.clickOn("draft");
    const pane = await launch("draft.html");
    for (const n of [2, 3]) {
      ui.send("/reload");
      await ui.see("load " + n);
      assert.equal(DEAD(pane), false);
      assert.equal(rex().picture, "pi | Viewer");
    }
    ui.send("/rich set viewer.place dock");
    await until(() => DEAD(pane) && rex().picture === "pi", "the setting closed the split");
    ui.clickOn("draft");
    await ui.see(/draft\.html .*Close/);
    ui.clickOn("Close");
    await ui.exit();
  },
);

test(
  "a gallery in a narrow Rex tab sits below the chat and keeps every quick key press",
  { timeout: 35000 },
  async (t) => {
    const { ui, pi, launch, rex } = await inRex(t, { mode: "fullscreen", columns: 90 });
    const paths = Array.from({ length: 5 }, (_, i) => {
      const file = join(pi.project, "test-" + (i + 1) + ".png");
      writeFileSync(file, noisePng(40 + i, 30));
      return file;
    });
    paste(ui, paths.join("\n"));
    await ui.see("[Image #5]");
    ui.clickOn("[Image #5]");
    const pane = await launch("test-5.png");
    assert.equal(rex().picture, "pi / Viewer");
    await pane.see(/5\/5/);
    pane.key("C-p", "C-p", "C-p");
    await pane.see(/test-2\.png.*2\/5/, "three steps from the last item");
    pane.clickOn("Close");
    await until(() => DEAD(pane), "the viewer closed");
  },
);

test("the next click retries a split that was refused once", { timeout: 40000 }, async (t) => {
  const { ui, pi, launch } = await inRex(t, { mode: "fullscreen", columns: 150 });
  pi.program(
    "rex",
    `#!/bin/sh\nif ! test -f "$HOME/tried"; then touch "$HOME/tried"; exit 1; fi\nexec '${process.execPath}' '${REX}' "$@"\n`,
  );
  const file = join(pi.project, "draft.html");
  writeFileSync(file, "<h1>Plan</h1>");
  paste(ui, file);
  await ui.see("[File #1]");
  ui.clickOn("[File #1]");
  await ui.see(/draft\.html .*Close/, "the fallback dock");
  ui.clickOn("Close");
  await ui.see((view) => !/draft\.html .*Close/.test(view), "the dock closes");
  ui.clickOn("[File #1]");
  const pane = await launch("draft.html");
  pane.key("q");
  await until(() => DEAD(pane), "the pane closed");
});

test("a crashed viewer is reported and the next model call can open a replacement", { timeout: 45000 }, async (t) => {
  const { ui, launch, rex } = await inRex(t);
  ui.send("Show.");
  const pane = await launch();
  await ui.see("Choose in the page.");
  process.kill(Number(pane.tmux("display-message", "-p", "-t", "pi:0.0", "#{pane_pid}")), "SIGKILL");
  await ui.see("viewer stopped unexpectedly");
  await until(() => rex().picture === "pi", "the crashed viewer disappeared");
  ui.send("Show again.");
  const again = await launch();
  await ui.see((view) => view.split("Choose in the page.").length >= 3, "the second page");
  await ui.exit();
  await until(() => DEAD(again), "the replacement ended");
});

test("opening an artifact during a report moves the check to the visible pane", { timeout: 40000 }, async (t) => {
  const { ui, pi, launch } = await inRex(t, { open: "off" });
  ui.send("Compare.");
  await ui.see("Rendering the page");
  ui.send("/rich view");
  await launch();
  await ui.see("Choose in the page.");
  const report = textOf(pi.model.requests[1].messages.at(-1));
  assert.match(report, /beside the chat/);
  assert.match(report, /No errors/);
  await ui.exit();
});

test("over SSH an unseen check never claims a window is visible on the remote Mac", { timeout: 30000 }, async (t) => {
  const pi = await richPi(t, {
    env: { TERM_PROGRAM: "Apple_Terminal", PI_IMAGE_PROTOCOL: "none", SSH_CONNECTION: "192.0.2.1 1234 192.0.2.2 22" },
    respond: answer,
    files: { "pi-rich-content/config.json": { schema: 4, artifacts: { libraries: false, picture: false } } },
  });
  const ui = pi.terminal(t, { args: ["--no-builtin-tools"] });
  await ui.see("Fixture ready");
  ui.send("Show.");
  await ui.see("Choose in the page.");
  const result = textOf(pi.model.requests[1].messages.at(-1));
  assert.match(result, /over SSH/);
  assert.match(result, /No errors\.[\s\S]*Text on the page:\s+B/);
  await ui.exit();
});

test("the separate viewer exits even when Pi cannot run a shutdown hook", { timeout: 35_000 }, async (t) => {
  const { ui, launch, rex } = await inRex(t);
  ui.send("Compare.");
  const pane = await launch();
  ui.type(TOGGLE);
  await until(() => rex().picture === "pi" && !DEAD(pane), "the pane is hidden");
  process.kill(Number(ui.tmux("display-message", "-p", "-t", "pi:0.0", "#{pane_pid}")), "SIGKILL");
  await until(() => DEAD(pane), "the socket closes with Pi and its viewer ends");
});

test(
  "Show images off keeps the first report hidden but /rich view opens a private window",
  { timeout: 40_000 },
  async (t) => {
    const pi = await richPi(t, {
      env: graphics,
      settings: { terminal: { showImages: false } },
      files: {
        "pi-rich-content/config.json": {
          schema: 4,
          viewer: { place: "window" },
          artifacts: { picture: false, libraries: false },
        },
      },
      respond: answer,
    });
    const ui = pi.terminal(t, { session: "manual", args: ["--no-builtin-tools"] });
    await ui.see("Fixture ready");
    ui.send("Compare.");
    await ui.see("Choose in the page.");
    assert.match(textOf(pi.model.requests[1].messages.at(-1)), /The page is ready/);
    await idle(ui, "hidden");
    ui.send("/rich view");
    if (process.platform === "linux") await ui.see(/No local desktop/);
    else {
      ui.send("Compare once more.");
      await ui.see(() => pi.model.requests.length >= 4, "the next report sees the manually opened window");
      assert.match(textOf(pi.model.requests[3].messages.at(-1)), /private browser window/);
      await idle(ui, "visible");
    }
    assert.doesNotMatch(ui.screen, /Plans .*Close|Turn on .*Show images/);
    await ui.exit();
  },
);

test(
  "without terminal pictures the real Pi shows a private window, or reports a missing desktop, and describes the page",
  { timeout: 40_000 },
  async (t) => {
    const pi = await richPi(t, {
      env: { TERM_PROGRAM: "Apple_Terminal", PI_IMAGE_PROTOCOL: "none" },
      respond: answer,
      files: { "pi-rich-content/config.json": { schema: 4, artifacts: { picture: false, libraries: false } } },
    });
    const ui = pi.terminal(t, { session: "window", args: ["--no-builtin-tools"] });
    await ui.see("Fixture ready");
    ui.send("Compare.");
    await ui.see("Choose in the page.");
    const result = textOf(pi.model.requests[1].messages.at(-1));
    assert.match(result, process.platform === "linux" ? /no graphical display/ : /private browser window/);
    assert.match(result, /No errors\.[\s\S]*Text on the page:\s+B/);
    assert.doesNotMatch(ui.screen, /Plans .*Close/);
    await ui.exit();
  },
);

for (const columns of [176, 90])
  test(
    "tmux inside Rex uses the available space and leaves focus in Pi at " + columns + " columns",
    { timeout: 35_000 },
    async (t) => {
      const pi = await richPi(t, { env: { TERM_PROGRAM: "tmux", REX_BLOCK: FakeRex.PI }, respond: answer });
      const outer = Terminal.start(t, {
        command: [process.execPath, "-e", "process.stdin.resume()"],
        env: pi.env,
        cwd: pi.project,
        columns,
      });
      const state = (format, target = "pi:0.0") => outer.tmux("display-message", "-p", "-t", target, format).trim();
      outer.tmux("set-option", "-g", "allow-passthrough", "on");
      Object.assign(pi.env, {
        TMUX: state("#{socket_path},#{pid},0"),
        TMUX_PANE: state("#{pane_id}"),
        TERM: "tmux-256color",
      });
      const ui = pi.terminal(t, { mode: "regular", args: ["--no-builtin-tools"] });
      await ui.see("Fixture ready");
      ui.send("Compare.");
      await ui.see("Choose in the page.");
      assert.equal(state("#{window_panes}"), "2", ui.screen);
      assert.equal(state("#{pane_active}"), "1");
      assert.equal(Number(state("#{pane_width}")) === columns, columns < 96, "narrow splits go below");
      await until(() => {
        const view = outer.tmux("capture-pane", "-p", "-t", "pi:0.1");
        return /Plans .*Close/.test(view) && view.includes("\u{10eeee}");
      }, "the pane displays the title and the picture");
      assert.match(textOf(pi.model.requests[1].messages.at(-1)), /beside the chat/);
      const viewer = state("#{pane_id}", "pi:0.1");
      ui.type(TOGGLE);
      await until(
        () => state("#{window_panes}") === "1" && state("#{session_windows}") === "2",
        "the viewer is in a window of its own",
      );
      ui.type(TOGGLE);
      await until(() => state("#{window_panes}") === "2" && state("#{session_windows}") === "1", "the viewer is back");
      assert.equal(state("#{pane_id}", "pi:0.1"), viewer);
      assert.equal(Number(state("#{pane_width}")) === columns, columns < 96);
      await ui.exit();
      await until(() => state("#{window_panes}") === "1", "the split is gone");
    },
  );
