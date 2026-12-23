import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { cleanUp } from "../../../../scripts/pi/testkit/cleanup.mjs";
import { recordingContext, recordingPi } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { readJson, setEnv, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import piModels from "../../src/extension.ts";
import { apiKey } from "../support/accounts.mjs";

const CHANNEL = { id: "deepseek-api-2", base: "deepseek", auth: "api_key", account: "Second" };
const SETTINGS = { enabledModels: ["deepseek/native", "deepseek-api-2/added"] };
const PROVIDERS = { deepseek: { keep: true }, [CHANNEL.id]: { baseUrl: "http://127.0.0.1:1" } };

async function uninstall(t, { files = {}, confirm = () => true } = {}) {
  const agentDir = writeFiles(tempDir(t), {
    "pi-models/config.json": { accounts: { channels: [CHANNEL] } },
    "auth.json": { deepseek: apiKey("synthetic") },
    "models.json": { providers: PROVIDERS },
    "settings.json": SETTINGS,
    ...files,
  });
  const mark = Symbol.for("orbit.pi-models.uninstall-asked");
  delete globalThis[mark];
  t.after(() => delete globalThis[mark]);
  setEnv(t, { PI_CODING_AGENT_DIR: agentDir });
  if (Object.hasOwn(files, "auth.json") && files["auth.json"] === undefined) rmSync(join(agentDir, "auth.json"));
  const { pi, emit } = recordingPi({ getFlag: () => true });
  await piModels(pi);
  const file = (name) => join(agentDir, name);
  const { ctx, record } = recordingContext(agentDir, {
    reload: undefined,
    answers: { confirm: () => confirm(agentDir) },
  });
  cleanUp(t, () => emit("session_shutdown", { reason: "quit" }, ctx));
  await emit("session_start", { reason: "startup" }, ctx);
  await until(() => record.notices.length, "the outcome of the uninstall");
  return {
    file,
    read: (name) => readJson(file(name)),
    question: record.questions[0].message,
    outcome: record.notices.at(-1),
  };
}

for (const enabled of [true, false])
  test("uninstall never removes a built-in account named by a channel, accounts.enabled=" + enabled, async (t) => {
    const channels = [CHANNEL, { ...CHANNEL, id: "deepseek", base: "google" }];
    const app = await uninstall(t, { files: { "pi-models/config.json": { accounts: { enabled, channels } } } });
    assert.doesNotMatch(app.question, /Sign out deepseek\b/);
    assert.deepEqual(app.read("settings.json").enabledModels, ["deepseek/native"]);
    assert.deepEqual(app.read("models.json").providers, { deepseek: PROVIDERS.deepseek });
  });

test("a large models.json loses only the approved provider, including after another edit", async (t) => {
  const filler = "x".repeat(300 * 1024);
  const app = await uninstall(t, {
    files: { "models.json": { providers: PROVIDERS, filler } },
    confirm: (dir) => {
      writeFiles(dir, { "models.json": { providers: { ...PROVIDERS, later: { keep: true } }, filler } });
      return true;
    },
  });
  const result = app.read("models.json");
  assert.equal(result.filler.length, filler.length);
  assert.deepEqual(Object.keys(result.providers), ["deepseek", "later"]);
});

test("changing the provider being removed while the question is open keeps the newer definition and data", async (t) => {
  const app = await uninstall(t, {
    confirm: (dir) => {
      writeFiles(dir, { "models.json": { providers: { ...PROVIDERS, [CHANNEL.id]: { changed: true } } } });
      return true;
    },
  });
  assert.deepEqual(app.read("models.json").providers[CHANNEL.id], { changed: true });
  assert.equal(app.outcome.level, "error");
  assert.equal(existsSync(app.file("pi-models/config.json")), true);
});

test("a standalone copy appearing at confirmation retains its accounts", async (t) => {
  const app = await uninstall(t, {
    confirm: (dir) => {
      writeFiles(dir, { "extensions/model-accounts.ts": "export default function () {}" });
      return true;
    },
  });
  assert.deepEqual(app.read("settings.json"), SETTINGS);
  assert.deepEqual(app.read("models.json").providers, PROVIDERS);
  assert.equal(app.outcome.level, "error");
});

test("an account signed in again during the question is no longer approved for logout", async (t) => {
  const app = await uninstall(t, {
    files: { "auth.json": { [CHANNEL.id]: apiKey("first") } },
    confirm: (dir) => {
      writeFiles(dir, { "auth.json": { [CHANNEL.id]: apiKey("new") } });
      return true;
    },
  });
  assert.equal(app.outcome.level, "error");
  assert.deepEqual(app.read("settings.json"), SETTINGS);
  assert.ok(existsSync(app.file("pi-models/config.json")));
});

test("accounts added to config by another window while deciding are not silently deleted", async (t) => {
  const app = await uninstall(t, {
    confirm: (dir) => {
      writeFiles(dir, {
        "pi-models/config.json": { accounts: { channels: [CHANNEL, { ...CHANNEL, id: "deepseek-api-3" }] } },
      });
      return true;
    },
  });
  assert.equal(app.outcome.level, "error");
  assert.equal(app.read("pi-models/config.json").accounts.channels.length, 2);
});

test("a new unrelated sign-in is preserved but does not prevent removal", async (t) => {
  const app = await uninstall(t, {
    files: { "auth.json": undefined },
    confirm: (dir) => {
      writeFiles(dir, { "auth.json": { unrelated: apiKey("new") } });
      return true;
    },
  });
  assert.equal(app.outcome.level, "info");
  assert.deepEqual(Object.keys(app.read("auth.json")), ["unrelated"]);
});
