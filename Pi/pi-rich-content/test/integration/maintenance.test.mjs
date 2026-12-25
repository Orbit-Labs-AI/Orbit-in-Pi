import assert from "node:assert/strict";
import { existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { recordingContext } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { uninstallPlan } from "../../src/app/installation.ts";
import { sessionFolders } from "../../src/artifacts/store.ts";
import { abandonedFolders, sweepAbandoned } from "../../src/files/temporary.ts";
import { IDENTITY } from "../../src/identity.ts";
import { VersionLog } from "../../src/kit/lifecycle/record.ts";
import { createSettings } from "../../src/settings.ts";
import { recordGhostty } from "../../src/setup/ghostty.ts";

test("cleanup removes abandoned previews and browser profiles but leaves live and recent directories", (t) => {
  const temp = tempDir(t);
  const dir = (name) => join(temp, name);
  const day = 24 * 60 * 60 * 1000;
  for (const [name, owner, days] of [
    ["pi-rich-preview-self", process.pid, 20],
    ["pi-rich-visual-live", process.ppid, 20],
    ["pi-rich-page-dead", 999999999, 0],
    ["pi-rich-viewer-orphan", 999999999, 0],
    ["pi-rich-preview-old", undefined, 8],
    ["pi-rich-visual-recent", undefined, 1],
    ["unrelated-dir", undefined, 90],
  ]) {
    mkdirSync(dir(name));
    if (owner) writeFileSync(join(dir(name), ".owner-pid"), String(owner));
    const then = new Date(Date.now() - day * days);
    utimesSync(dir(name), then, then);
  }
  const abandoned = abandonedFolders(temp)
    .map((file) => file.slice(temp.length + 1))
    .sort();
  assert.deepEqual(abandoned, [
    "pi-rich-page-dead",
    "pi-rich-preview-old",
    "pi-rich-viewer-orphan",
    "pi-rich-visual-recent",
  ]);
  sweepAbandoned(temp);
  for (const [name, exists] of [
    ["pi-rich-preview-self", true],
    ["pi-rich-visual-live", true],
    ["pi-rich-page-dead", false],
    ["pi-rich-viewer-orphan", false],
    ["pi-rich-preview-old", false],
    ["pi-rich-visual-recent", true],
    ["unrelated-dir", true],
  ])
    assert.equal(existsSync(dir(name)), exists, name);
});

test("declining artifact removal keeps both user pages and their working copies and offers no unowned app", async (t) => {
  const agentDir = tempDir(t),
    temp = tempDir(t);
  const log = new VersionLog(agentDir, IDENTITY);
  log.start();
  const settings = createSettings(agentDir).load();
  settings.set("input.dock", true);
  const data = join(agentDir, IDENTITY.dataDir);
  writeFiles(data, {
    "artifacts/one/page.html": "page",
    "artifacts/one/copies/hash/notes.doc": "notes",
    "artifact-state/view.json": {},
  });
  const { ctx, record } = recordingContext(agentDir, { answers: { confirm: () => false } });
  const plan = await uninstallPlan(ctx, { agentDir, log }, settings, { temp });
  assert.equal(record.questions.length, 1);
  assert.match(record.questions[0].title, /2 (artifacts|files)/);
  assert.deepEqual(
    plan.paths.sort(),
    ["artifact-state", "config.json", "state.json"].map((name) => join(data, name)),
  );
  assert.ok(plan.notes.some((note) => note.includes(sessionFolders(agentDir))));
  assert.deepEqual(plan.steps, []);
  plan.freeze();
  assert.throws(() => settings.set("input.dock", false), /uninstalled/);
});

test("only recorded and explicitly approved Ghostty installs are removed, and a failed removal gives a manual command", async (t) => {
  const agentDir = tempDir(t),
    temp = tempDir(t);
  const log = new VersionLog(agentDir, IDENTITY);
  log.start();
  const settings = createSettings(agentDir).load();
  const brew = "/synthetic tools/brew";
  recordGhostty(log, brew);
  const calls = [];
  const run = async (cmd, args) => {
    calls.push([cmd, args]);
    return { code: 1, killed: false };
  };
  const plan = async (yes) => {
    const { ctx, record } = recordingContext(agentDir, { answers: { confirm: () => yes } });
    const result = await uninstallPlan(ctx, { agentDir, log }, settings, { temp, run });
    assert.match(record.questions[0].title, /Ghostty/);
    return result;
  };
  assert.deepEqual((await plan(false)).steps, []);
  const removal = await plan(true);
  assert.deepEqual(removal.paths, [join(agentDir, IDENTITY.dataDir)]);
  assert.deepEqual(calls, []);
  await assert.rejects(removal.steps[0].run(), /brew uninstall --cask ghostty/);
  assert.deepEqual(calls, [[brew, ["uninstall", "--cask", "ghostty"]]]);
});
