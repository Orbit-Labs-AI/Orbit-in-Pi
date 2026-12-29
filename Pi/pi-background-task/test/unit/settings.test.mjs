import assert from "node:assert/strict";
import test from "node:test";
import { tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { IDENTITY } from "../../src/identity.ts";
import { SettingsStore } from "../../src/kit/settings/store.ts";
import { SETTINGS } from "../../src/settings.ts";

function settings(t, env, stored) {
  const agentDir = tempDir(t);
  if (stored) writeFiles(agentDir, { "pi-background-task/config.json": stored });
  return new SettingsStore(SETTINGS, { agentDir, identity: IDENTITY, environment: "fallback", env }).load();
}

test("saved pane settings override current environment variables, which override legacy ones", (t) => {
  assert.equal(settings(t, { PI_REX_BG_PANES: "0" }).get("rex.panes"), false);
  assert.equal(settings(t, { PI_REX_BG_PANES_MODE: "rw" }).get("rex.attach"), "interactive");
  assert.equal(settings(t, { PI_BACKGROUND_TASK_REX_PANES: "on", PI_REX_BG_PANES: "0" }).get("rex.panes"), true);
  const stored = settings(t, { PI_BACKGROUND_TASK_REX_PANES: "off" }, { schema: 1, rex: { panes: true } });
  assert.deepEqual([stored.get("rex.panes"), stored.source("rex.panes")], [true, "file"]);
});

test("a file of an earlier release is read as it is, chosen defaults included", (t) => {
  const stored = { schema: 1, rex: { attach: "read-only", panes: false }, commands: { aliases: true } };
  const read = settings(t, { PI_REX_BG_PANES_MODE: "rw" }, stored);
  assert.deepEqual(
    read.keys.map((key) => `${key}=${read.shown(key)}`),
    [
      "rex.panes=off",
      "rex.attach=read-only",
      process.platform === "darwin" ? "keys.tasks=ctrl+shift+t" : "keys.tasks=ctrl+alt+b",
      "commands.aliases=on",
      "update.check=off",
    ],
  );
  assert.deepEqual(read.warnings, []);
});
