import assert from "node:assert/strict";
import { existsSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { readJson, setEnv, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { Accounts } from "../../src/accounts/accounts.ts";
import { AccountProviders } from "../../src/accounts/providers.ts";
import { AgyCli } from "../../src/agy/cli.ts";
import { AgySettings } from "../../src/settings.ts";
import { MockAgy } from "../support/agy.mjs";
import { PiWithAgy } from "../support/pi.mjs";

const TOKEN = ".gemini/antigravity-cli/antigravity-oauth-token-unified";
const signIn = (email) => ({ signal: AbortSignal.timeout(20_000), notify: () => {}, prompt: async () => email });

test("Pi's own /login adds accounts, and /logout deletes the sign-in of one from this computer", async (t) => {
  const pi = await PiWithAgy.start(t, { accounts: [], model: "other/other-model" });
  const { modelRuntime: runtime } = pi.session;
  const [names, models] = [
    (id) => runtime.getProvider(id)?.name,
    async (id) => (await runtime.getAvailable(id)).length,
  ];
  assert.equal(names("antigravity"), undefined, "there is no provider without a number");
  assert.equal(names("antigravity-1"), "Antigravity (AGY) · add account");
  assert.equal(runtime.getProvider("antigravity-1").auth.oauth.isSubscription, true);
  assert.equal(await models("antigravity-1"), 0, "it has no models before a sign-in");

  const [urls, prompts] = [[], []];
  await runtime.login("antigravity-1", "oauth", {
    signal: AbortSignal.timeout(20_000),
    notify: ({ type, url }) => void (type === "auth_url" && urls.push(url)),
    prompt: async ({ type }) => (prompts.push(type), "personal@example.com"),
  });
  assert.match(urls[0], /^https:\/\/accounts\.google\.com\//);
  assert.deepEqual(prompts, ["manual_code"], "the code is pasted into Pi's own dialog");
  await until(() => names("antigravity-2"), "the entry for the next account");
  assert.equal(names("antigravity-1"), "Antigravity (AGY) · personal@example.com");
  await until(() => models("antigravity-1"), "the account's models");
  await runtime.login("antigravity-2", "oauth", signIn("work@example.com"));
  await until(() => names("antigravity-3"), "the entry after that");
  assert.deepEqual(pi.state("config.json").accounts.list, [
    { id: "antigravity-1", label: "personal@example.com" },
    { id: "antigravity-2", label: "work@example.com" },
  ]);
  await until(() => models("antigravity-2"), "the second account's models");

  await runtime.logout("antigravity-1");
  assert.equal(await models("antigravity-1"), 0);
  await pi.noticed("antigravity-1: its Google sign-in is deleted from this computer");
  const files = (id) =>
    [TOKEN, ".gemini/antigravity-unified-session"].map((name) => existsSync(join(pi.accountHome(id), name)));
  assert.deepEqual(
    [files("antigravity-1"), files("antigravity-2")],
    [
      [false, false],
      [true, true],
    ],
  );
  assert.ok(existsSync(join(pi.accountHome("antigravity-1"), ".gemini")), "its conversations stay");
  assert.ok((await models("antigravity-2")) > 0);
});

test("a sign-in that fails, or that the user leaves, adds no account and no home", async (t) => {
  const pi = await PiWithAgy.start(t, { accounts: [], model: "other/other-model" });
  const { modelRuntime: runtime } = pi.session;
  await assert.rejects(runtime.login("antigravity-1", "oauth", signIn("wrong code")), /the code is wrong/);
  await assert.rejects(runtime.login("antigravity-1", "oauth", signIn("")), /cancelled/);
  assert.equal(pi.state("config.json").accounts.list.length, 0);
  assert.equal(existsSync(pi.accountHome("antigravity-1")), false);
});

test("/logout ends the account's processes, also while a turn is starting on one", async (t) => {
  const pi = await PiWithAgy.start(t, { scenario: { openDelayMs: 400 } });
  writeFiles(pi.accountHome(), { [TOKEN]: JSON.stringify({ email: "me@example.com" }) });
  const run = pi.ask("hello");
  await pi.asked("session/new");
  await pi.session.modelRuntime.logout("antigravity-1");
  await run;
  assert.equal(pi.replies.at(-1).stopReason, "error");
  await pi.noticed("its Google sign-in is deleted");
  await pi.agy.ended();
  assert.equal(pi.agy.processes.length, 1, "nothing starts it again with the old sign-in");
});

/** What a Pi window registered when it loaded. */
function openWindow(agy) {
  const [accounts, configs, notices] = [new Accounts(new AgySettings().load()), new Map(), []];
  const providers = new AccountProviders({
    accounts,
    catalog: { entries: [], refresh: async () => [] },
    cli: new AgyCli({ get: () => agy.binary }),
    stream: () => {},
    pi: () => ({
      registerProvider: (id, config) => configs.set(id, config),
      unregisterProvider: (id) => configs.delete(id),
    }),
    endProcesses: async () => {},
    notify: (message) => notices.push(message),
  });
  providers.sync();
  const add = async (email) => {
    const [id, config] = [...configs].find(([, { name }]) => name.endsWith("add account"));
    await config.oauth.login({ onAuth() {}, onPrompt: async () => email });
    return id;
  };
  return { configs, notices, add, accounts };
}

function machine(t, files = {}) {
  const [root, agy] = [tempDir(t), new MockAgy(t)];
  setEnv(t, { PI_CODING_AGENT_DIR: root, HOME: root });
  writeFiles(root, files);
  return { root, agy };
}

test("cancelling the first login after reinstall keeps conversations left without a sign-in", async (t) => {
  const note = "pi-antigravity/accounts/antigravity-1/.gemini/antigravity-cli/conversations/note";
  const { root, agy } = machine(t, { [note]: "kept" });
  const window = openWindow(agy);
  await assert.rejects(window.add(""), /Login cancelled/);
  assert.equal(readFileSync(join(root, note), "utf8"), "kept");
  assert.deepEqual(window.accounts.ids, []);
});

test("a failed login leaves a home that replaced its own while waiting for a code", async (t) => {
  const { root, agy } = machine(t);
  const home = join(root, "pi-antigravity/accounts/antigravity-1");
  const { oauth } = openWindow(agy).configs.get("antigravity-1");
  await assert.rejects(
    oauth.login({
      onAuth() {},
      onPrompt: async () => {
        renameSync(home, join(root, "old"));
        writeFiles(home, { note: "new" });
        return "";
      },
    }),
    /Login cancelled/,
  );
  assert.equal(readFileSync(join(home, "note"), "utf8"), "new");
});

test("an already cancelled login does not start agy", async (t) => {
  const { agy } = machine(t);
  const { oauth } = openWindow(agy).configs.get("antigravity-1");
  await assert.rejects(
    oauth.login({ signal: AbortSignal.abort(), onAuth() {}, onPrompt: async () => "" }),
    /Login cancelled/,
  );
  assert.deepEqual(agy.commands, []);
});

for (const reason of ["cancellation", "agy exiting"]) {
  test(`${reason} releases an account while Pi's manual code prompt is still open`, async (t) => {
    const { root, agy } = machine(t);
    const abort = new AbortController();
    const input = Promise.withResolvers();
    const { oauth } = openWindow(agy).configs.get("antigravity-1");
    const cancelled = reason === "cancellation";
    if (!cancelled)
      agy.play({ cli: { "login --no-browser": { stdout: "https://accounts.google.com/login\n", code: 1 } } });
    let asked = false;
    const login = oauth
      .login({
        signal: abort.signal,
        onAuth() {},
        onManualCodeInput() {
          asked = true;
          return input.promise;
        },
      })
      .catch((error) => error.message);
    try {
      await until(() => asked, "the code prompt");
      if (cancelled) abort.abort();
      const claims = join(root, "pi-antigravity/adding-accounts.json");
      await until(() => !readJson(claims)["antigravity-1"], "the sign-in to release the account", { timeoutMs: 1_000 });
      assert.match(await login, cancelled ? /Login cancelled/ : /agy login exited/);
      assert.equal(existsSync(join(root, "pi-antigravity/accounts/antigravity-1")), false);
    } finally {
      input.resolve("");
      await login;
    }
  });
}

test("adding an account in two Pi windows keeps both sign-ins", async (t) => {
  const { root, agy } = machine(t);
  const [one, two] = [openWindow(agy), openWindow(agy)];
  const [first, second] = await Promise.allSettled([one.add("alice@example.com"), two.add("bob@example.com")]);
  assert.equal(first.value, "antigravity-1");
  assert.match(second.reason.message, /Another sign-in is adding antigravity-1 right now/);
  await two.accounts.has("antigravity-1");
  await assert.rejects(two.add("bob@example.com"), /antigravity-1 was added in another Pi window meanwhile/);
  await until(() => two.configs.has("antigravity-2"), "the second window to offer the next id");
  assert.equal(await two.add("bob@example.com"), "antigravity-2");
  assert.deepEqual(one.accounts.entries, [
    { id: "antigravity-1", label: "alice@example.com" },
    { id: "antigravity-2", label: "bob@example.com" },
  ]);
  const email = (id) => readJson(join(root, "pi-antigravity", "accounts", id, TOKEN)).email;
  assert.deepEqual([email("antigravity-1"), email("antigravity-2")], ["alice@example.com", "bob@example.com"]);
});

test("a window that ended in the middle of a sign-in blocks nobody", async (t) => {
  const claims = "pi-antigravity/adding-accounts.json";
  const { root, agy } = machine(t, { [claims]: { "antigravity-1": 2_147_483_646 } });
  assert.equal(await openWindow(agy).add("carol@example.com"), "antigravity-1");
  assert.deepEqual(readJson(join(root, claims)), {});
});

test("only a sign-in Pi has removed is deleted, and only once", async (t) => {
  const { root, agy } = machine(t, {
    "pi-antigravity/config.json": { accounts: { list: [{ id: "antigravity-1" }, { id: "antigravity-2" }] } },
    "auth.json": { "antigravity-1": {} },
  });
  const { configs, notices } = openWindow(agy);
  const refresh = (id, credential) => configs.get(id).refreshModels({ credential });
  await refresh("antigravity-1");
  writeFiles(root, { "auth.json": "{ half written" });
  await refresh("antigravity-1");
  writeFiles(root, { "auth.json": {} });
  await refresh("antigravity-2");
  await refresh("antigravity-1");
  await refresh("antigravity-1");
  await until(() => notices.length === 1, "the sign-out");
  assert.deepEqual(agy.commands, ["logout"], "one still stored, not to be read, or never signed in through Pi stays");
  await refresh("antigravity-1", { type: "oauth" });
  await refresh("antigravity-1");
  await until(() => notices.length === 2, "the next sign-out");
});
