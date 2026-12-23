import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { plainTheme, recordingContext } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { readJson, tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { CommandHub } from "../../src/command/hub.ts";
import { settingsCommands } from "../../src/settings/commands.ts";
import { choice, shortcut, toggle, text } from "../../src/settings/setting.ts";
import { SettingsStore } from "../../src/settings/store.ts";
import { sample } from "../support/sample.mjs";

const about = (label) => ({ group: "Pane", label, description: `About ${label}.` });

function app(t, context) {
  const agentDir = tempDir(t);
  const identity = sample("/");
  const store = new SettingsStore(
    {
      "pane.open": toggle(true, about("Open")),
      "pane.side": choice("right", ["right", "left"], about("Side")),
      "note.label": text("", about("Label")),
      "keys.pane": shortcut({ mac: "ctrl+shift+p", other: "ctrl+alt+p" }, about("Key")),
    },
    { agentDir, identity, env: {} },
  ).load();
  const hub = new CommandHub({ identity, about: "", bare: "settings" }, settingsCommands(store, { identity }));
  return { store, hub, ...recordingContext(agentDir, context) };
}

test("set and reset change the file, name what is allowed, and complete keys and values", async (t) => {
  const { store, hub, ctx, record } = app(t);
  await hub.run("set pane.side LEFT", ctx);
  await hub.run("set keys.pane ctrl+shift+u", ctx);
  assert.deepEqual(
    record.notices.map(({ message }) => message),
    ["pane.side = left", "keys.pane = ctrl+shift+u · applies after /reload"],
  );
  for (const wrong of ["set", "set pane.top on", "set pane.side top"]) await hub.run(wrong, ctx);
  assert.deepEqual(
    record.notices.slice(2).map(({ level }) => level),
    ["warning", "warning", "warning"],
  );
  assert.match(record.notices.at(-1).message, /pane\.side takes right \| left/);
  await hub.run("reset pane.side", ctx);
  await hub.run("reset all", ctx);
  assert.deepEqual(readJson(store.file), { schema: 1 });
  assert.deepEqual(
    (await hub.complete("set pane.")).map(({ value }) => value),
    ["set pane.open", "set pane.side"],
  );
  assert.deepEqual(
    (await hub.complete("set pane.open o")).map(({ label }) => label),
    ["on", "off"],
  );
  assert.deepEqual(
    (await hub.complete("reset a")).map(({ label }) => label),
    ["all"],
  );
  assert.equal(await hub.complete("set keys.pane "), null, "a free value has no candidates");
});

test("the panel cycles values in Pi's settings list and shows a failed write instead of ending Pi", async (t) => {
  initTheme("dark", false);
  const { store, hub, ctx, record } = app(t);
  const ready = Promise.withResolvers();
  ctx.ui.custom = (create) =>
    new Promise((resolve) => {
      ready.resolve(create({ terminal: { rows: 30 }, requestRender() {} }, plainTheme, undefined, resolve));
    });
  const closed = hub.run("settings", ctx);
  const panel = await ready.promise;
  const lines = () => panel.render(100).join("\n");
  assert.match(lines(), /Pi Sample settings[^]*Pane · Open[^]*on[^]*Pane · Side[^]*right/);
  panel.handleInput("\r");
  assert.equal(store.get("pane.open"), false);
  store.freeze();
  panel.handleInput("\r");
  assert.match(record.notices.at(-1).message, /was uninstalled/);
  panel.handleInput("\u001b");
  await closed;
});

test("without a terminal interface the settings are listed as text", async (t) => {
  const { hub, ctx, record } = app(t, { mode: "rpc" });
  await hub.run("", ctx);
  assert.match(
    record.notices[0].message,
    /^pane\.open = on\npane\.side = right\nnote\.label = \(none\)\nkeys\.pane = .*\nChange a value with \/sample set <key> <value>\.$/,
  );
});

for (const input of ["set note.label", "set note.label    ", "reset all typo", "reset note.label typo"])
  test("incomplete or extra arguments leave the file and subscribers alone: " + input, async (t) => {
    const { store, hub, ctx, record } = app(t);
    await hub.run("set note.label keep", ctx);
    const before = readFileSync(store.file, "utf8");
    let changes = 0;
    store.subscribe(() => changes++);
    await hub.run(input, ctx);
    assert.equal(readFileSync(store.file, "utf8"), before);
    assert.equal(changes, 0);
    assert.equal(record.notices.at(-1).level, "warning");
    await hub.run("set note.label none", ctx);
    assert.equal(store.get("note.label"), "");
  });

test("a label keeps its original value but cannot turn terminal text around", async (t) => {
  const { store, hub, ctx, record } = app(t, { mode: "rpc" });
  await hub.run("set note.label bad\u202elabel", ctx);
  await hub.run("settings", ctx);
  assert.equal(store.get("note.label"), "bad\u202elabel");
  assert.doesNotMatch(record.notices.map((n) => n.message).join(""), /\u202e/);
});
