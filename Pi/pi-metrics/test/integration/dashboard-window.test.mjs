import assert from "node:assert/strict";
import test from "node:test";
import { setEnv, tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { FakeRex } from "../../../../scripts/pi/testkit/rex.mjs";
import { Screen } from "../../../../scripts/pi/testkit/screen.mjs";
import { Terminal } from "../../../../scripts/pi/testkit/terminal.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { OverlayWindow } from "../../src/dashboard/overlay-window.ts";
import { RexClient } from "../../src/kit/rex/client.ts";
import { SideStrip } from "../../src/kit/rex/strip.ts";
import { paleWords } from "../support/contrast.mjs";
import { openEngine } from "../support/engine.mjs";
import { agentFolder } from "../support/extension.mjs";
import { metricsSession, plain, reply } from "../support/session.mjs";

const NO_AGENT = {
  PI_SUBAGENT_CHILD: undefined,
  PI_SUBAGENT_CHILD_AGENT: undefined,
  PI_SUBAGENT_PARENT_PID: undefined,
  PI_SUBAGENT_RUN_ID: undefined,
};

/** A session in Rex, or without `rex` in a plain terminal. */
async function started(t, { rex, config, env = {}, ...options } = {}) {
  agentFolder(t, { config });
  setEnv(t, { ...NO_AGENT, REX_BLOCK: rex ? FakeRex.PI : undefined, ...env });
  const s = await metricsSession(t, { ...options, pi: rex ? { exec: rex.exec() } : {} });
  await s.emit("session_start");
  return s;
}

const tab = (s, width = 110) => plain(s.screen.overlay.render(width));

test("in Rex the dashboard opens beside Pi, where and as wide as the settings say, and a change of the width holds at once", async (t) => {
  const rex = new FakeRex();
  const s = await started(t, { rex });
  assert.equal(await s.command("pane"), "Pi Metrics live side-pane open in Rex (1-6 tabs, q to close).");
  assert.deepEqual([rex.picture, rex.shares], ["pi | pi-metrics", { pi: 0.58, "pi-metrics": 0.42 }]);
  assert.equal(rex.state.focused, FakeRex.PI);
  assert.equal(await s.command("pane ratio 30"), "Pi Metrics side-pane ratio set to 30%.");
  assert.equal(rex.shares["pi-metrics"], 0.3);
  await s.command("set pane.ratio 50");
  await s.command("pane focus");
  assert.deepEqual([rex.shares["pi-metrics"], rex.state.focused === FakeRex.PI], [0.5, false]);
  await s.command("pane");
  assert.equal(rex.panes.length, 1, "one is enough");
  assert.equal(await s.command("pane close"), "Pi Metrics side-pane closed.");
  assert.equal(rex.picture, "pi");
  assert.equal(await s.command("pane side left"), "Pi Metrics side-pane placement set to left.");
  await s.command("pane toggle");
  assert.deepEqual([rex.picture, rex.shares["pi-metrics"]], ["pi-metrics | pi", 0.5]);
  assert.equal(await s.command("pane toggle"), "Pi Metrics side-pane closed.");
  await s.command("pane below");
  assert.equal(rex.picture, "pi / pi-metrics", "for this session");
  await s.emit("session_shutdown");
  assert.equal(rex.picture, "pi", "the pane ends with the session");
});

/** Rex restarted under an open dashboard and left a shell; Pi's next session with the same Rex. */
async function afterRestart(t) {
  const rex = new FakeRex();
  const s = await started(t, { rex });
  await s.command("pane left");
  const [old] = rex.panes;
  const answer = rex.answer;
  rex.answer = () => {
    throw new Error("Rex stopped");
  };
  await s.emit("session_shutdown");
  delete globalThis[Symbol.for("orbit.rex.side-strip.v1")];
  rex.answer = answer;
  const terminal = Terminal.start(t, { command: ["/bin/sh"], cwd: tempDir(t), env: process.env });
  const pid = Number(terminal.tmux("display-message", "-p", "#{pane_pid}"));
  rex.restart({ [old]: { foreground: { name: "sh", pid }, ancestors: [] } });
  return { rex, old, next: await metricsSession(t, { pi: { exec: rex.exec() } }) };
}

test("the dashboard returns in place after Rex restarts and a second open reuses it", async (t) => {
  const { rex, old, next } = await afterRestart(t);
  await next.emit("session_start");
  await until(() => rex.panes.length === 1 && rex.panes[0] !== old, "the dashboard to replace its shell");
  assert.equal(rex.picture, "pi-metrics | pi");
  assert.equal(rex.state.focused, FakeRex.PI);
  const [again] = rex.panes;
  await next.command("pane");
  assert.deepEqual(rex.panes, [again]);
  await next.command("pane close");
  assert.equal(rex.picture, "pi");
});

test("a dashboard that cannot return leaves no empty shell and says why, unless its session is over", async (t) => {
  for (const isOver of [false, true]) {
    const { rex, next } = await afterRestart(t);
    const answer = rex.answer.bind(rex);
    rex.answer = (args) => {
      if (!args.includes("session.new_split")) return answer(args);
      if (isOver) next.expire();
      throw new Error("no room");
    };
    await next.emit("session_start");
    await until(() => rex.picture === "pi", "no empty shell");
    // An error that nobody catches would end Pi, and this test with it.
    await new Promise(setImmediate);
    const told = next.notices.filter(({ message }) => message.includes("no room"));
    assert.deepEqual([told.length, told[0]?.level], isOver ? [0, undefined] : [1, "warning"]);
  }
});

test("it joins the panes other packages opened beside Pi, and its width is that of all of them", async (t) => {
  const rex = new FakeRex();
  const s = await started(t, { rex });
  const strip = new SideStrip(new RexClient({ exec: rex.exec(), block: FakeRex.PI }));
  const task = await strip.open({ label: "task", command: ["cat"] }, { side: "right", share: 0.4 });
  await s.command("pane");
  assert.equal(rex.picture, "pi | (task / pi-metrics)");
  await s.command("pane ratio 30");
  assert.deepEqual(rex.shares, { pi: 0.7, task: 0.15, "pi-metrics": 0.15 });
  await s.command("pane close");
  assert.equal(rex.picture, "pi | task");
  await strip.close(task);
});

test("what opens and closes it runs one after another, however fast it comes", async (t) => {
  const rex = new FakeRex();
  const s = await started(t, { rex });
  await Promise.all([s.command("pane"), s.command("pane close")]);
  assert.equal(rex.picture, "pi", "closed although it was still being opened");
  await Promise.all([s.command("pane toggle"), s.command("pane toggle")]);
  assert.equal(rex.picture, "pi");
  const opening = s.command("pane");
  await s.emit("session_shutdown");
  await opening;
  assert.equal(rex.picture, "pi", "also when the session ends in between");
});

test("a pane the user closed is opened anew, and one Rex cannot open is replaced by the overlay", async (t) => {
  const rex = new FakeRex();
  const s = await started(t, { rex });
  await s.command("pane");
  rex.drop(rex.panes[0]);
  await s.command("pane toggle");
  assert.equal(rex.picture, "pi | pi-metrics");
  await s.command("pane close");
  const answer = rex.answer.bind(rex);
  rex.answer = (args) => {
    if (args.includes("session.new_split")) throw new Error("no room");
    return answer(args);
  };
  await s.command("pane");
  assert.match(tab(s), /1 Overview/);
});

test("without Rex it opens over Pi, takes keys as Pi's interface sends them, and gives them back when it closes", async (t) => {
  const s = await started(t, { config: { schema: 1, keys: { dashboard: "ctrl+shift+b" } } });
  await s.respond(reply({ content: [{ type: "text", text: "A visible answer." }] }));
  const toggle = () => s.shortcuts.get("ctrl+shift+b").handler(s.ctx);
  await toggle();
  const send = (...keys) => keys.forEach((key) => s.screen.overlay.handleInput(key));
  assert.match(tab(s), /fixture\/model[^]*1 Overview/);
  send("4");
  assert.match(tab(s), /A visible answer\./);
  send("\x1b[63u");
  assert.match(tab(s), /zoom into the calls/);
  send("\x1b[27u");
  assert.match(tab(s), /A visible answer\./, "Escape closed the help alone");
  send("/", "\x1b[118u", "\x1b[105u", "\x1b[105;1:3u", "\x1b[115u", "\x1b[13u");
  assert.match(tab(s), /\/\s*vis\s[^]*A visible answer\./, "typed, where letting go of a key is no key");
  send("m");
  assert.ok(s.screen.overlay, "a plain m is a key of the dashboard");
  send("\x1b[98;6u");
  assert.equal(s.screen.overlay, undefined, "the shortcut that opened it");
  await toggle();
  send("\x1b[99;5u");
  assert.equal(s.screen.overlay, undefined, "Ctrl+C");
  await toggle();
  send("q");
  assert.equal(s.screen.overlay, undefined);
  await toggle();
  await toggle();
  assert.equal(s.screen.overlay, undefined);
});

test("the overlay follows the session, takes clicks and the wheel, and closes with it", async (t) => {
  const s = await started(t);
  await s.command("pane");
  const { overlay } = s.screen;
  await s.respond();
  const drawn = overlay.render(110);
  assert.match(plain(drawn), /now ≈[\d.]+ tok\/s/);
  const column = plain(drawn[1]).indexOf("5 Trajectory");
  const point = (fields) => overlay.handleMouse({ x: column + 2, y: 1, ...fields });
  assert.deepEqual(point({ type: "press", button: "left" }), { handled: true, render: false });
  assert.deepEqual(point({ type: "click", button: "left" }), { handled: true, render: true });
  assert.match(tab(s), /No step yet/);
  assert.deepEqual(point({ type: "wheel", wheelDelta: 1, y: 9 }), { handled: true, render: true });
  assert.equal(point({ type: "press", button: "right" }), undefined);
  assert.equal(point({ type: "move" }), undefined);
  await s.command("pane close");
  assert.equal(s.screen.overlay, undefined, "a command does not wait for the user");
  await s.command("pane");
  await s.emit("session_shutdown");
  assert.equal(s.screen.overlay, undefined);
});

test("a closed overlay listens to nothing any more, whoever closed it", async (t) => {
  const { feed } = openEngine(t);
  for (const close of [
    (screen) => screen.press("q"),
    (_screen, window) => window.close(),
    (screen) => screen.replaceSession(),
  ]) {
    const screen = new Screen(t);
    let listeners = 0;
    const source = {
      getSnapshot: () => feed.getSnapshot(),
      answer: () => null,
      subscribe: () => (listeners++, () => void listeners--),
    };
    const window = new OverlayWindow({ ui: screen.ui }, { source, pi: { appearance: "dark" }, closeKey: "alt+d" });
    await screen.settled();
    assert.deepEqual([listeners, window.closed], [1, false]);
    close(screen, window);
    await screen.settled();
    assert.deepEqual([listeners, window.closed], [0, true], String(close));
  }
});

test("on a phone Pi keeps the dashboard's controls visible when the terminal turns", async (t) => {
  const s = await started(t);
  const screen = new Screen(t, { columns: 32, rows: 10 });
  s.ctx.ui.custom = screen.ui.custom;
  await s.command("pane");
  assert.match(screen.text, /Overview/);
  screen.press("6");
  assert.match(screen.text, /Codemode/);
  assert.match(screen.text, /q close/);
  screen.resize(100, 15);
  assert.match(screen.text, /No script yet/);
  screen.clickOn("close");
  assert.doesNotMatch(screen.text, /Codemode/);
});

test("only a terminal with a user gets a dashboard, and a wrong word is told how it is meant", async (t) => {
  const rex = new FakeRex();
  const s = await started(t, { rex });
  for (const [command, message] of [
    ["pane upwards", /^Usage: \/metrics pane \[open\|close/],
    ["pane ratio 90", /^Usage: \/metrics pane ratio <20-70>/],
    ["pane side up", /^Usage: \/metrics pane side/],
  ])
    assert.match(await s.command(command), message);
  assert.equal(s.notices.at(-1).level, "warning");
  const rpc = await started(t, { rex, mode: "rpc", sessionId: "rpc" });
  assert.match(await rpc.command("pane"), /needs Pi's interactive terminal/);
  for (const agent of [{ PI_SUBAGENT_CHILD: "1" }, { PI_SUBAGENT_RUN_ID: "run" }]) {
    setEnv(t, { ...NO_AGENT, ...agent });
    assert.match(await s.command("pane"), /needs Pi's interactive terminal/);
  }
  setEnv(t, { ...NO_AGENT, PI_SUBAGENT_CHILD: "0" });
  assert.equal(rex.calls.length, 0);
  await s.command("pane");
  assert.equal(rex.panes.length, 1);
});

test("over Pi it changes its colors with Pi's theme", async (t) => {
  const s = await started(t, { env: { COLORTERM: "truecolor" } });
  await s.respond(reply());
  await s.command("pane");
  const readable = () =>
    ["light", "dark"].filter((theme) => !Object.keys(paleWords(s.screen.overlay.render(110).join("\n"), theme)).length);
  assert.deepEqual(readable(), ["dark"], "a Pi that names no appearance");
  s.ctx.ui.theme.appearance = "light";
  assert.deepEqual(readable(), ["light"]);
});

test("a pane that Rex could not close is not said to be closed, and the next try takes it away", async (t) => {
  const rex = new FakeRex();
  const s = await started(t, { rex });
  const answer = rex.answer.bind(rex);
  let busy = false;
  rex.answer = (args) => {
    if (busy && args[1] === "close") throw new Error("busy");
    return answer(args);
  };
  for (const [close, closed] of [
    ["pane close", "Pi Metrics side-pane closed."],
    ["pane toggle", "Pi Metrics side-pane closed."],
  ]) {
    await s.command("pane");
    busy = true;
    assert.match(await s.command(close), /^Rex did not close the Pi Metrics side-pane/);
    assert.match(await s.command("pane"), /^Rex did not close the Pi Metrics side-pane/, "no second one beside it");
    assert.equal(rex.picture, "pi | pi-metrics");
    busy = false;
    assert.equal(await s.command("pane close"), closed);
    assert.equal(rex.picture, "pi");
  }
  await s.command("pane");
  busy = true;
  await s.command("pane close");
  busy = false;
  await s.command("pane");
  assert.equal(rex.picture, "pi | pi-metrics", "a new one in the place of the old");
});
