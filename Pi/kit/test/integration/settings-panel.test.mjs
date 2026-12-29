import assert from "node:assert/strict";
import test from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { recordingContext } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { Screen } from "../../../../scripts/pi/testkit/screen.mjs";
import { CommandHub } from "../../src/command/hub.ts";
import { settingsCommands } from "../../src/settings/commands.ts";
import { choice, count, shortcut, text, toggle } from "../../src/settings/setting.ts";
import { SettingsStore } from "../../src/settings/store.ts";
import { SIZES } from "../support/layout.mjs";
import { sample } from "../support/sample.mjs";

const LIMIT = { timeout: 10_000 };
const PATH = `/srv/somebody/${"a folder with a long name/".repeat(9)}THE-END`;
const about = (group, label, more = {}) => ({
  group,
  label,
  description: `What ${label} does, to the last word.`,
  ...more,
});

/** The settings of a plugin in Pi's own fullscreen screen, with what they leave in the input field. */
async function panel(t, size = {}) {
  const agentDir = tempDir(t);
  const identity = sample("/");
  const store = new SettingsStore(
    {
      "recording.samples": toggle(true, about("Recording", "Keep request samples")),
      "pane.side": choice("right", ["right", "left", "below"], about("Dashboard pane", "Side")),
      "pane.width": count(40, { min: 20, max: 80, steps: [30, 40, 50] }, about("Dashboard pane", "Width in percent")),
      "files.program": text(PATH, about("Files", "Program that opens them")),
      "keys.pane": shortcut({ mac: "ctrl+shift+b", other: "ctrl+alt+b" }, about("Shortcuts", "Open the pane")),
      ...Object.fromEntries(
        Array.from({ length: 12 }, (_, i) => [`more.item${i}`, toggle(false, about("More", `Switch number ${i}`))]),
      ),
    },
    { agentDir, identity, env: {} },
  ).load();
  const hub = new CommandHub({ identity, about: "", bare: "settings" }, settingsCommands(store, { identity }));
  const screen = new Screen(t, size);
  const { ctx, record } = recordingContext(agentDir);
  let typed;
  Object.assign(ctx.ui, screen.ui, { setEditorText: (value) => (typed = value) });
  const closed = hub.run("settings", ctx);
  await screen.settled();
  return { screen, store, record, closed, typed: () => typed };
}

test("at every size the panel fits, and a change is seen where it is made", LIMIT, async (t) => {
  for (const [columns, rows] of SIZES) {
    const { screen, store } = await panel(t, { columns, rows });
    const at = `${columns} by ${rows}`;
    const shows = (value) => {
      const from = screen.rows.findIndex((row) => row.startsWith("›"));
      assert.ok(from >= 0, `${at}: a selected row\n${screen.text}`);
      const own = screen.rows.slice(from, from + 3).join("\n");
      assert.match(own, new RegExp(`Keep request samples[^]*\\b${value}\\b`), `${at}\n${screen.text}`);
    };
    shows("on");
    screen.press("enter");
    shows("off");
    assert.equal(store.get("recording.samples"), false, at);
    assert.ok(screen.rows.length <= rows && screen.rows.every((row) => visibleWidth(row) <= columns), at);
    assert.match(screen.text, /Esc/, `${at}: the way out`);
    screen.press("escape");
  }
});

test("a tap turns a switch over like Enter does, and what a row cannot show whole is read first", LIMIT, async (t) => {
  const { screen, store } = await panel(t, { columns: 40, rows: 15 });
  screen.clickOn("Keep request samples");
  assert.equal(store.get("recording.samples"), false);
  assert.match(screen.text, /Keep request samples\s+off/);
  screen.press("enter");
  assert.equal(store.get("recording.samples"), true);
  for (let i = 0; i < 3; i++) screen.wheel(1);
  screen.press("enter");
  assert.match(screen.text, /─ Program that opens them ─/, "its value is longer than the row");
  assert.equal(store.get("files.program"), PATH);
});

for (const [way, pick] of [
  ["Enter", (screen) => screen.press("down", "enter")],
  ["its digit", (screen) => screen.press("2")],
  ["a tap", (screen) => screen.clickOn("left")],
])
  test(`further choices are offered with the one that holds, and ${way} takes another`, LIMIT, async (t) => {
    const { screen, store } = await panel(t, { columns: 32, rows: 10 });
    screen.press("down", "enter");
    assert.match(screen.text, /─ Side ─[^]*›1 right +now\n[^]*2 left\n[^]*3 below/);
    assert.equal(store.get("pane.side"), "right", "looking changes nothing");
    pick(screen);
    assert.equal(store.get("pane.side"), "left");
    assert.match(screen.text, /› Side\s+left/, "back at the setting, with its new value");
  });

for (const [way, open, end] of [
  ["keys", (screen) => screen.press("right"), (screen) => screen.press("end")],
  ["taps", (screen) => screen.clickOn("→"), (screen) => Array.from({ length: 40 }, () => screen.wheel(1))],
])
  test(`on the smallest screen all there is to know about a setting is read by ${way}`, LIMIT, async (t) => {
    const { screen, closed } = await panel(t, { columns: 32, rows: 10 });
    screen.press("down", "down", "down");
    open(screen);
    const seen = new Set();
    for (let page = 0; page < 30; page++) {
      for (const row of screen.rows) seen.add(row.trim());
      if (way === "keys") screen.press("down", "down");
      else screen.wheel(1);
    }
    end(screen);
    for (const row of screen.rows) seen.add(row.trim());
    const all = [...seen].join(" ");
    for (const part of ["THE-END", "text, or none", "files.program", "to the last word."])
      assert.ok(all.includes(part), part);
    screen.press("escape");
    assert.match(screen.text, /› Program that opens them/, "back at the same setting");
    screen.press("escape");
    await closed;
  });

test("a setting that is typed comes into the input field with its command and its value", LIMIT, async (t) => {
  const { screen, store, closed, typed } = await panel(t, { columns: 100, rows: 40 });
  screen.type("open the pane");
  screen.press("enter");
  await closed;
  assert.equal(typed(), `/sample set keys.pane ${store.get("keys.pane")}`);
});

test(
  "what was searched and selected stays when the screen turns, and Escape leaves the search first",
  LIMIT,
  async (t) => {
    const { screen, closed } = await panel(t, { columns: 80, rows: 24 });
    screen.type("more 7");
    assert.match(screen.text, /› More · Switch number 7 +off/, "by its group too");
    assert.doesNotMatch(screen.text, /number 8/);
    screen.resize(32, 10);
    assert.match(screen.text, /\/ more 7[^]*› Switch number 7/);
    screen.press("escape");
    screen.resize(120, 45);
    assert.match(screen.text, /› More · Switch number 7/);
    assert.match(screen.text, /number 8/);
    screen.press("escape");
    await closed;
  },
);

test("on the smallest screen a value that cannot be saved is told in the panel, and Pi goes on", LIMIT, async (t) => {
  const { screen, store, record, closed } = await panel(t, { columns: 32, rows: 10 });
  store.freeze();
  screen.press("enter");
  assert.match(screen.rows.join(" "), /was uninstalled/);
  assert.equal(store.get("recording.samples"), true);
  screen.press("escape", "escape");
  await closed;
  assert.deepEqual(record.notices, []);
});

test(
  "a setting read at the start says so when it is changed, and no value can steer the terminal",
  LIMIT,
  async (t) => {
    const { screen, store, record } = await panel(t, { columns: 100, rows: 40 });
    store.set("files.program", "/bad\u202ename");
    screen.type("open the pane");
    assert.match(screen.text, /Applies after \/reload/);
    assert.doesNotMatch(screen.ansi.join(""), /\u202e/);
    assert.deepEqual(record.notices, []);
  },
);
