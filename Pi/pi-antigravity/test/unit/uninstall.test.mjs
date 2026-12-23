import assert from "node:assert/strict";
import { existsSync, readFileSync, renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setEnv, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { CarrierHome } from "../../src/carrier/home.ts";
import { uninstallPlan } from "../../src/commands/uninstall.ts";
import { removalTargets, uninstallSummary } from "../../src/kit/lifecycle/uninstall.ts";
import { allowStateWrites, stateWritesBlocked } from "../../src/state/files.ts";
import { accountsDir, antigravityDir } from "../../src/state/paths.ts";

function installation(t, ids = []) {
  const root = tempDir(t);
  const agent = join(root, "agent");
  const agy = join(root, "agy");
  setEnv(t, { PI_CODING_AGENT_DIR: agent, AGY_APP_DATA_DIR: agy });
  const calls = [];
  const plugin = {
    accounts: { ids },
    stop: async () => calls.push("stop"),
    providers: { unregister: () => calls.push("unregister") },
    settings: { freeze: () => calls.push("freeze") },
  };
  const plan = (confirm) => uninstallPlan(plugin, { ui: { confirm } });
  return { plan, agent, agy, calls, data: antigravityDir(), homes: accountsDir() };
}

async function clean(plan) {
  for (const step of plan.steps) await step.run();
}

test("the summary lists paths once, names every model prefix and leaves AGY's own settings alone", async (t) => {
  const { plan, agent, agy, data } = installation(t, ["antigravity-1"]);
  writeFiles(agy, { "settings.json": { orchestrator: { planner: "gemini-4-neon" } } });
  writeFiles(agent, { "antigravity-bridge/notes.txt": "keep" });
  writeFiles(data, { "acp-homes/one/log": "" });
  const removal = plan();
  const paths = removalTargets([...removal.paths, join(data, "acp-homes/one")]);
  assert.deepEqual(paths, [join(data, "acp-homes")]);
  assert.deepEqual(removal.paths, [join(data, "acp-homes")]);
  const summary = uninstallSummary([], paths, removal.signIns, removal);
  assert.match(summary, /orchestrator planner and executor/);
  assert.match(summary, /antigravity-1\/\*, antigravity\/\* models/);
  assert.match(summary, /Sign out antigravity-1/);
  await clean(removal);
  assert.ok(existsSync(join(agy, "settings.json")));
});

test("uninstall stops before unregistering and freezes writes even for a runtime kept across /reload", async (t) => {
  const { plan, calls, data } = installation(t);
  const kept = await import("../../src/state/files.ts?load=previous");
  t.after(allowStateWrites);
  const removal = plan();
  assert.deepEqual(removal.signIns, []);
  await removal.stop();
  removal.freeze();
  assert.deepEqual(calls, ["stop", "unregister", "freeze"]);
  assert.equal(stateWritesBlocked(), true);
  kept.writeState(join(data, "models-cache.json"), {});
  assert.throws(() => new CarrierHome({ account: { appDataDir: data }, endpoint: null }), /uninstalled/);
  assert.equal(existsSync(data), false);
  allowStateWrites();
  assert.equal(kept.stateWritesBlocked(), false);
});

test("uninstall keeps homes unless confirmed and removes the data folder once empty", async (t) => {
  const { plan, homes, data } = installation(t);
  writeFiles(homes, { "antigravity-2/note": "keep" });
  writeFiles(data, { "sessions.json": {} });
  const asked = [];
  const removal = plan(async (title) => {
    asked.push(title);
    return false;
  });
  assert.ok(removal.paths.includes(join(data, "sessions.json")));
  assert.ok(!removal.paths.some((path) => path === data || path.startsWith(homes)));
  await clean(removal);
  assert.deepEqual(asked, ["Delete the added Antigravity accounts too?"]);
  assert.ok(existsSync(join(homes, "antigravity-2/note")));
  await clean(plan(async () => true));
  assert.equal(existsSync(data), false);
});

test("uninstall needs no account approval for .DS_Store and also removes a cache written after the plan", async (t) => {
  const { plan, homes, data } = installation(t);
  writeFiles(homes, { ".DS_Store": "" });
  const removal = plan(() => assert.fail("no account to ask about"));
  writeFiles(data, { "models-cache.json": {} });
  await clean(removal);
  assert.equal(existsSync(data), false);
});

test("uninstall deletes only homes named in the question, not later additions or replacements", async (t) => {
  const { plan, homes, agent } = installation(t);
  writeFiles(homes, { "antigravity-1/note": "old", "antigravity-2/note": "approved" });
  await clean(
    plan(async (_title, question) => {
      assert.match(question, /antigravity-1/);
      assert.match(question, /antigravity-2/);
      assert.doesNotMatch(question, /antigravity-3/);
      renameSync(join(homes, "antigravity-1"), join(agent, "earlier"));
      writeFiles(homes, { "antigravity-1/note": "replacement", "antigravity-3/note": "new" });
      return true;
    }),
  );
  assert.equal(existsSync(join(homes, "antigravity-2")), false);
  assert.equal(readFileSync(join(homes, "antigravity-1/note"), "utf8"), "replacement");
  assert.equal(readFileSync(join(homes, "antigravity-3/note"), "utf8"), "new");
});

test("uninstall never treats unrecognized contents as an empty accounts folder", async (t) => {
  const { plan, homes } = installation(t);
  writeFiles(homes, { "elsewhere/note": "personal", ".hidden/note": "hidden", "other.txt": "other" });
  await clean(plan(() => assert.fail("no managed home to ask about")));
  for (const name of ["elsewhere/note", ".hidden/note", "other.txt"]) assert.ok(existsSync(join(homes, name)));
});

test("uninstall refuses an accounts path it cannot list as a directory", (t) => {
  const { plan, data, homes } = installation(t);
  writeFiles(data, { accounts: "not a directory" });
  assert.throws(() => plan(), /directory/i);
  assert.equal(readFileSync(homes, "utf8"), "not a directory");
});

test("uninstall does not follow an accounts link into an unrelated folder", (t) => {
  const { plan, data, homes, agy } = installation(t);
  writeFiles(data, { "sessions.json": {} });
  writeFiles(agy, { "antigravity-1/note": "kept" });
  symlinkSync(agy, homes, "junction");
  assert.throws(() => plan(), /directory/i);
  assert.equal(readFileSync(join(agy, "antigravity-1/note"), "utf8"), "kept");
});
