import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { DockView } from "../../src/pane/dock-view.ts";
import { RemoteDisplay } from "../../src/pane/remote.ts";
import { sdkFile, tui } from "../support/host.mjs";
import { letGo } from "../support/viewer-session.mjs";
import { viewerFixture } from "../support/viewer-stage.mjs";

const { KeybindingsManager } = await import(sdkFile("core/keybindings.js").href);
const CTRL_D = "\x04";
const TOGGLE = "\x1b[118;6u";

/** The dock in Pi's own screen with the keyboard, and a viewer that only does what the test says. */
function docked(t, { full = false, before } = {}) {
  const f = viewerFixture(t);
  const previous = tui.getKeybindings();
  tui.setKeybindings(new KeybindingsManager());
  t.after(() => tui.setKeybindings(previous));
  let prompt = "";
  f.scope.ctx.ui.getEditorText = () => prompt;
  const sent = [];
  const writes = [];
  const { write } = f.terminal;
  f.terminal.write = (text) => (writes.push(text), write.call(f.terminal, text));
  const toggled = [];
  const host = {
    send: (message) => sent.push(message),
    away: () => toggled.length % 2 === 1,
    toggle: () => toggled.push(TOGGLE),
    hide() {},
    changed() {},
  };
  before?.(f);
  const dock = new DockView(f.scope, host, { place: "dock", full }, true);
  t.after(() => dock.dispose());
  f.lines();
  assert.equal(f.editor.focused, false);
  return {
    ...f,
    dock,
    sent,
    writes,
    write: (text) => (prompt = text),
    /** Presses a key and says what the viewer hears of it. */
    press(key) {
      sent.length = 0;
      f.terminal.input(key);
      return sent.filter(({ type }) => type === "input");
    },
  };
}

for (const full of [false, true])
  test(`the key that ends Pi goes from a ${full ? "full" : "docked"} viewer to the chat, unless something there takes it`, async (t) => {
    const { dock, editor, press, write } = docked(t, { full });
    const asked = [{ type: "input", data: CTRL_D, exit: true }];
    assert.deepEqual(press(CTRL_D), asked);
    assert.equal(editor.typed, "", "only the viewer knows whether a field has the cursor");
    dock.output({ type: "exit", taken: true });
    assert.equal(editor.typed, "");
    press(CTRL_D);
    dock.output({ type: "exit", taken: false });
    assert.equal(editor.typed, CTRL_D);
    const release = "\x1b[100;5:3u";
    assert.deepEqual(press(release), [{ type: "input", data: release }]);
    write("a draft");
    assert.deepEqual(press(CTRL_D), [{ type: "input", data: CTRL_D }], "Pi would not end with a draft either");
  });

test("while the dock is on its way out the chat gets each key once, and not again when it is let go", (t) => {
  const { editor, press } = docked(t);
  for (const key of [TOGGLE, ..."so"]) {
    press(key);
    press(letGo(key));
  }
  assert.equal(editor.typed, "so", "the toggle would bring the viewer back, and each letter stand there twice");
});

test("Escape that closes something in the viewer does not leave it as well once the key is let go", (t) => {
  const { dock, editor, press } = docked(t);
  const drawn = (holdsEscape) => dock.output({ type: "rows", changed: [], length: 0, holdsEscape });
  drawn(true);
  assert.equal(press("\x1b").length, 1, "the viewer closes its search");
  drawn(false);
  press(letGo("\x1b"));
  assert.equal(editor.focused, false);
  press("\x1b");
  assert.equal(editor.focused, true);
});

test("the key that ends Pi finds the chat under a full viewer that was laid out again", (t) => {
  const { dock, editor, press } = docked(t, { full: true });
  dock.restore();
  press(CTRL_D);
  dock.output({ type: "exit", taken: false });
  assert.equal(editor.typed, CTRL_D);
});

for (const answered of [false, true])
  test(`Pi stops sending pictures as soon as it drains input; the last reply ${answered ? "has arrived" : "can still arrive"}`, async (t) => {
    const drained = [];
    const before = ({ terminal }) => {
      terminal.drainInput = async (max, idle = 50) => drained.push({ max, idle });
    };
    const { dock, terminal, writes } = docked(t, { before });
    const draw = (text) => dock.output({ type: "draw", text: "\x1b_G" + text + "\x1b\\" });
    const reply = "\x1b_Gi=7;OK\x1b\\";
    draw("a=q,f=100,i=7,t=f;L3RtcC9h");
    terminal.input(reply);
    draw("a=T,f=100,U=1,i=7,q=0,t=f;L3RtcC9h");
    if (answered) terminal.input(reply);
    const ending = terminal.drainInput(1000);
    writes.length = 0;
    draw("a=T,f=100,U=1,i=7,q=0,t=f;L3RtcC9i");
    assert.deepEqual(writes, [], "after the exit key, not even before the screen goes down");
    await ending;
    assert.equal(drained[0].max, 1000, "no extension to Pi's deadline");
    assert.equal(drained[0].idle > 50, !answered, "a slow terminal can still answer the last file transfer");
    dock.dispose();
    await terminal.drainInput(800);
    assert.deepEqual(drained[1], { max: 800, idle: 50 });
  });

test("once Pi has taken its screen down, no picture asks the terminal for an answer that the shell would get", (t) => {
  const { dock, scope, screen, sent, terminal, writes } = docked(t);
  const picture = "\x1b_Ga=T,f=100,U=1,i=7,q=0,t=f;L3RtcC9h\x1b\\";
  const removed = "\x1b_Ga=d,d=I,i=7,q=2\x1b\\";
  dock.output({ type: "draw", text: picture });
  assert.equal(writes.at(-1), picture);
  screen.stop();
  // Pi prints the chat with a screen of the other kind before it ends.
  for (const last of [screen, new tui.TuiMainScreen(terminal, false, tmpdir())]) {
    scope.surface.screen = last;
    sent.length = writes.length = 0;
    terminal.write("\x1b[2J");
    assert.deepEqual(sent, [], "a viewer that heard of the clear would send its picture again");
    dock.output({ type: "draw", text: picture });
    dock.output({ type: "draw", text: removed });
    assert.deepEqual(writes, ["\x1b[2J", removed]);
  }
});

for (const full of [false, true])
  test(`a panel that closes while a ${full ? "full" : "docked"} viewer has the keyboard leaves it to the chat`, (t) => {
    const panel = () => ({ render: () => ["a panel"], invalidate() {}, handleInput() {} });
    const panels = [];
    const before = ({ screen }) => panels.push(screen.showOverlay(panel()), screen.showOverlay(panel()));
    const { dock, editor, lines, press, screen } = docked(t, { full, before });
    assert.equal(dock.focused, true);
    for (const { hide } of panels) hide();
    lines();
    press(CTRL_D);
    dock.output({ type: "exit", taken: false });
    assert.equal(editor.typed, CTRL_D);
    press("\x1b");
    dock.dispose();
    assert.equal(screen.getFocusedComponent(), editor);
  });

test("a viewer that hangs or goes before it answers leaves the key that ends Pi to the chat", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { dock, editor, press } = docked(t);
  press(CTRL_D);
  t.mock.timers.tick(900);
  assert.equal(editor.typed, "");
  assert.deepEqual(press(CTRL_D), [], "holding the key cannot extend the wait");
  t.mock.timers.tick(200);
  assert.equal(editor.typed, CTRL_D);
  press(CTRL_D);
  dock.withdraw();
  assert.deepEqual([editor.focused, editor.typed], [true, CTRL_D + CTRL_D]);
  t.mock.timers.tick(2000);
  assert.equal(editor.typed, CTRL_D + CTRL_D, "once");
});

test("hiding the dock gives the chat its columns and the keyboard at once, also when the viewer hangs", async (t) => {
  const { editor, lines, scope } = viewerFixture(t);
  const display = new RemoteDisplay({ scope, driver: "dock", chat: { notice: assert.fail } });
  t.after(() => display.dispose());
  const start = { kind: "card", key: "notes", title: "Notes", path: "/notes", detail: "Preview unavailable" };
  const shown = () => lines().some((line) => line.includes(start.detail));
  await display.show({ start, index: () => 0, count: () => 1 }, true);
  await until(shown, "the card in the dock");
  assert.equal(editor.focused, false);
  const [viewer] = execFileSync("/bin/ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8" })
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter(([, parent, ...command]) => Number(parent) === process.pid && command.join(" ").includes("pane/main.mjs"));
  process.kill(Number(viewer[0]), "SIGSTOP");
  const hidden = display.setVisible(false, true);
  await until(() => editor.focused && !shown(), "the chat alone", { timeoutMs: 1000 });
  process.kill(Number(viewer[0]), "SIGCONT");
  await hidden;
  assert.equal(display.state, "away");
});
