import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { recordingContext, recordingPi } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { readJson, setEnv, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import piModels from "../../src/extension.ts";
import { IDENTITY } from "../../src/identity.ts";
import { PackageLifecycle } from "../../src/kit/lifecycle/lifecycle.ts";
import { SessionUi } from "../../src/kit/session-ui.ts";
import { announceStart } from "../../src/package/startup.ts";
import { openSettings } from "../../src/settings.ts";
import { apiKey, CHANNELS, oauth, STANDALONE } from "../support/accounts.mjs";
import { openAccounts } from "../support/registered.mjs";
import { startSession } from "../support/session.mjs";

const { version } = IDENTITY;
const TERMINAL = { mode: "tui" };
const STAMP = "2026-12-01T00:00:00.000Z";
const installed = (was) => ({
  "pi-models/state.json": { schema: 1, version: was, installedAt: STAMP, updatedAt: STAMP },
});
const CHECKS = { "pi-models/config.json": { update: { check: true } } };
const [CLAUDE] = CHANNELS;

/** The start of an installation from npm, on its own or in Orbit in Pi: this checkout is a clone, which never asks npm. */
function startOf(t, { exec, folder = `npm/node_modules/${IDENTITY.packageName}` }) {
  setEnv(t, { PI_OFFLINE: undefined });
  const agentDir = writeFiles(tempDir(t), CHECKS);
  const { ctx, record, expire } = recordingContext(agentDir, { isProjectTrusted: () => true });
  const ui = new SessionUi();
  ui.attach(ctx);
  const identity = { ...IDENTITY, root: join(agentDir, folder) };
  return {
    agentDir,
    expire,
    ui,
    notices: record.notices,
    async announce() {
      const lifecycle = new PackageLifecycle(recordingPi({ exec }).pi, agentDir, identity);
      const settings = openSettings(agentDir);
      await announceStart({ lifecycle, settings, accounts: { notes: [] }, features: [] }, ui);
    },
  };
}

test("the first start says nothing and an update says where it came from; only a terminal session records it", async (t) => {
  const state = (pi) => (existsSync(pi.file("pi-models/state.json")) ? readJson(pi.file("pi-models/state.json")) : {});
  const first = await startSession(t, {}, TERMINAL);
  await until(() => state(first).version === version, "the record");
  assert.deepEqual(first.notices, []);
  const updated = await startSession(t, installed("0.0.1"), TERMINAL);
  await until(() => updated.notices.length, "the note");
  assert.deepEqual(updated.notices, [{ message: `Pi Models ${version}\nUpdated from 0.0.1.`, level: "info" }]);
  assert.deepEqual([state(updated).version, state(updated).previousVersion], [version, "0.0.1"]);
  const rpc = await startSession(t, installed("0.0.1"));
  assert.deepEqual([rpc.notices, state(rpc).version], [[], "0.0.1"]);
});

test("the start names accounts that moved, settings and accounts it ignored, and accounts it could not save", async (t) => {
  const pi = await startSession(
    t,
    {
      ...installed(version),
      "pi-models/config.json": { decisions: { timeoutSec: 3 }, accounts: { channels: [{ id: "x" }] } },
      "pi-metrics/config.json": { accounts: { channels: [CLAUDE] } },
    },
    TERMINAL,
  );
  await until(() => pi.notices.length, "the notice");
  const [{ message, level }] = pi.notices;
  const lines = message.split("\n");
  assert.equal(lines[0], `Pi Models ${version}`);
  assert.match(lines[1], /^Moved 1 account channel from Pi Metrics settings/);
  assert.match(
    lines[2],
    /^Ignored invalid decisions\.timeoutSec in .*config\.json; it takes a whole number from 5 to 300\.$/,
  );
  assert.equal(level, "warning");
  const slots = { deepseek: apiKey("a"), "deepseek-api-2": apiKey("b") };
  const broken = await startSession(t, { "pi-models/config.json": "{ typo", "auth.json": slots }, TERMINAL);
  await until(() => broken.notices.length, "the notice");
  assert.match(broken.notices[0].message, /config\.json is not used because it is not valid JSON/);
  assert.match(broken.notices[0].message, /Could not save the new accounts deepseek-api-2: .* was left as it is/);
  assert.ok(broken.runtime.getProvider("deepseek-api-2"), "the account works in this session");
  assert.equal(readFileSync(broken.file("pi-models/config.json"), "utf8"), "{ typo");
});

test("with update.check on the start names a newer release and how to install it; off, npm is never asked", async (t) => {
  const asked = [];
  const exec = async (_command, args) => (asked.push(args.join(" ")), { code: 0, stdout: '"9.9.9"' });
  const quiet = startOf(t, { exec });
  writeFiles(quiet.agentDir, { "pi-models/config.json": {} });
  await quiet.announce();
  assert.deepEqual([quiet.notices, asked], [[], []]);
  const alone = startOf(t, { exec });
  writeFiles(alone.agentDir, {
    "settings.json": { packages: [`npm:${IDENTITY.packageName}`, "npm:neighbor@1.2.3"] },
    [`npm/node_modules/${IDENTITY.packageName}/package.json`]: { name: IDENTITY.packageName, version },
  });
  await alone.announce();
  assert.deepEqual(
    alone.notices.map(({ message }) => message),
    [`Pi Models 9.9.9 is available (installed ${version}). Update with: pi update npm:@orbit-labs-ai/pi-models`],
  );
  assert.deepEqual(asked, ["view @orbit-labs-ai/pi-models version --json"]);
  assert.ok(readJson(join(alone.agentDir, "pi-models/state.json")).lastUpdateCheck, "the next check is a day away");
});

for (const local of [false, true]) {
  test(`the hint replaces an exact ${local ? "project" : "user"} pin even with an unpinned copy beside it`, async (t) => {
    const name = IDENTITY.packageName;
    const folder = `npm/node_modules/${name}`;
    const exec = async () => ({ code: 0, stdout: '"9.9.9"' });
    const pi = startOf(t, { exec, folder: local ? ".pi/" + folder : folder });
    const plain = `npm:${name}`;
    const pinned = { source: `${plain}@${version}`, extensions: ["index.ts"] };
    writeFiles(pi.agentDir, {
      "settings.json": { packages: [local ? plain : pinned] },
      ".pi/settings.json": { packages: [local ? pinned : plain] },
      [folder + "/package.json"]: { name, version },
      [".pi/" + folder + "/package.json"]: { name, version },
    });
    await pi.announce();
    const command = `pi install ${local ? "--local " : ""}${plain}@9.9.9`;
    assert.ok(pi.notices[0].message.endsWith("Update with: " + command), pi.notices[0].message);
  });
}

test("in Orbit in Pi the hint names the bundle, since installing Pi Models beside it would load it twice", async (t) => {
  const bundle = "npm/node_modules/@orbit-labs-ai/orbit-in-pi";
  const exec = async () => ({ code: 0, stdout: '"9.9.9"' });
  const pi = startOf(t, { exec, folder: `${bundle}/Pi/pi-models` });
  const manifest = { name: "@orbit-labs-ai/orbit-in-pi", version, pi: { extensions: ["./Pi/pi-models/index.ts"] } };
  writeFiles(pi.agentDir, {
    "settings.json": { packages: [`npm:${IDENTITY.packageName}@${version}`, `npm:${manifest.name}`] },
    [`${bundle}/package.json`]: manifest,
  });
  await pi.announce();
  const [{ message }] = pi.notices;
  assert.match(message, /^Orbit in Pi 9\.9\.9 is available .* pi update npm:@orbit-labs-ai\/orbit-in-pi$/);
});

test("a session that ends while npm answers gets no hint, and nothing fails", { timeout: 10_000 }, async (t) => {
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  const pi = startOf(t, { exec: () => (started.resolve(), pending.promise) });
  const announcing = pi.announce();
  await started.promise;
  pi.ui.detach();
  pi.expire();
  pending.resolve({ code: 0, stdout: '"9.9.9"' });
  await announcing;
  assert.deepEqual(pi.notices, []);
});

const ASKED = Symbol.for("orbit.pi-models.uninstall-asked");

for (const [what, flag] of [
  ["start", false],
  ["start with the uninstall flag", true],
]) {
  test(`a session Pi replaces at whatever moment of its ${what} says and writes nothing more, and uses up no question`, async (t) => {
    t.after(() => delete globalThis[ASKED]);
    for (let steps = 0; steps < 40; steps++) {
      delete globalThis[ASKED];
      const agentDir = writeFiles(tempDir(t), {
        "pi-models/config.json": { accounts: { channels: [{ id: "x" }, CLAUDE] } },
      });
      setEnv(t, { PI_CODING_AGENT_DIR: agentDir });
      const { pi, emit } = recordingPi({ getFlag: () => flag, registerProvider: () => undefined });
      await piModels(pi);
      const context = { model: { provider: CLAUDE.id }, answers: { confirm: () => false } };
      const { ctx, record, expire } = recordingContext(agentDir, context);
      const started = emit("session_start", { reason: "new" }, ctx);
      for (let step = 0; step < steps; step++) await undefined;
      const ended = emit("session_shutdown", { reason: "new" }, ctx);
      const notices = [...record.notices];
      await ended;
      expire();
      await started;
      await nextTurn();
      const when = `ended after ${steps} steps`;
      assert.deepEqual(record.notices, notices, when);
      const announced = notices.some(({ message }) => message.startsWith("Pi Models"));
      assert.equal(existsSync(join(agentDir, "pi-models/state.json")), announced, when);
      assert.equal(Boolean(globalThis[ASKED]?.before), record.questions.length > 0, when);
    }
  });
}

test("--pi-models-uninstall removes the data, the accounts from settings and models.json, and asks once", async (t) => {
  const files = {
    "pi-models/config.json": { accounts: { channels: [CLAUDE] } },
    "settings.json": {
      enabledModels: ["anthropic-sub-1/claude-opus-5-5", "fixture/idle"],
      defaultProvider: "anthropic-sub-1",
      defaultModel: "claude-opus-5-5",
    },
    "auth.json": { "anthropic-sub-1": oauth("a") },
    "models.json": {
      providers: {
        "anthropic-sub-1": { baseUrl: "https://api.anthropic.com" },
        custom: { baseUrl: "http://127.0.0.1:1", api: "openai-completions", apiKey: "x", models: [] },
      },
    },
  };
  const leaving = { ...TERMINAL, flags: { "pi-models-uninstall": true } };
  const rpc = await startSession(t, files, { flags: leaving.flags });
  assert.deepEqual(rpc.questions, [], "only a terminal can ask");
  const pi = await startSession(t, files, leaving);
  await until(() => pi.notices.some(({ message }) => /was removed/.test(message)), "the uninstall");
  const [{ title, message }] = pi.questions;
  assert.equal(title, "Uninstall Pi Models?");
  assert.match(message, /Remove anthropic-sub-1 from models\.json/);
  assert.equal(existsSync(pi.file("pi-models")), false);
  assert.deepEqual(readJson(pi.file("settings.json")).enabledModels, ["fixture/idle"]);
  assert.deepEqual(Object.keys(readJson(pi.file("models.json")).providers), ["custom"]);
  assert.deepEqual(pi.runtime.getRegisteredProviderIds(), ["fixture"], "the session lost its providers, too");
  const next = await startSession(t, files, leaving);
  await until(() => existsSync(next.file("pi-models/state.json")), "a start as usual");
  assert.deepEqual(next.questions, [], "the flag is still set after /new");
});

test("accounts and keys that a standalone extension still uses are not the package's to remove", async (t) => {
  const { accounts } = await openAccounts(t, { channels: [CLAUDE], "extensions/model-accounts.ts": STANDALONE });
  assert.ok(accounts.find(CLAUDE.id), "they are copied");
  assert.deepEqual(accounts.owned, []);
  const alone = await openAccounts(t, { channels: [CLAUDE] });
  assert.deepEqual(alone.accounts.owned, [CLAUDE.id]);
});

test("the SDK session shuts down while its files still exist", async (t) => {
  let folderWasThere;
  const steps = [];
  await t.test("an embedded session", async (inner) => {
    const { agentDir, session, runtime, extension } = await startSession(inner);
    extension.handlers.get("session_shutdown").push(() => steps.push("shutdown"));
    const retire = runtime.dispose.bind(runtime);
    runtime.dispose = async () => {
      await retire();
      steps.push("runtime");
    };
    const dispose = session.dispose.bind(session);
    session.dispose = () => {
      folderWasThere = existsSync(agentDir);
      steps.push("session");
      dispose();
    };
  });
  assert.equal(folderWasThere, true);
  assert.deepEqual(steps, ["shutdown", "session", "runtime"]);
});
