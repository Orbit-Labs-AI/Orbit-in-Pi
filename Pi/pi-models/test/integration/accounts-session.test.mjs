import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { readJson } from "../../../../scripts/pi/testkit/files.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { apiKey, CHANNELS, oauth, STANDALONE } from "../support/accounts.mjs";
import { startSession } from "../support/session.mjs";

const byId = (id) => CHANNELS.find((channel) => channel.id === id);
const config = (channels, more) => ({ "pi-models/config.json": { schema: 1, accounts: { channels, ...more } } });
const nameOf = (pi, id) => pi.runtime.getProvider(id)?.name;
const claude = (pi, id) => pi.runtime.getModel(id, "claude-opus-5-5");

/** Signs in through Pi's own login, as /login does. */
const login = (pi, id, key) =>
  pi.runtime.login(id, "api_key", { signal: AbortSignal.timeout(10_000), prompt: async () => key, notify: () => {} });

/** Counts what Pi's model runtime is asked to register: each time it rebuilds its model list. */
function registrations(runtime) {
  const seen = [];
  for (const method of ["registerNativeProvider", "registerProvider", "unregisterProvider"]) {
    const original = runtime[method].bind(runtime);
    runtime[method] = (provider, ...rest) => {
      seen.push(`${method === "unregisterProvider" ? "-" : "+"}${provider.id ?? provider}`);
      return original(provider, ...rest);
    };
  }
  return seen;
}

test("accounts Pi Metrics kept are Pi Models' from the first start, by name in /login and /model, without a command", async (t) => {
  const channels = [byId("anthropic-api-1"), byId("anthropic-sub-1")];
  const accounts = { channels, labels: { "minimax-cn": "MiniMax API (CN)" } };
  const pi = await startSession(t, { "pi-metrics/config.json": { schema: 1, accounts } });
  assert.deepEqual(pi.config().accounts, accounts);
  assert.deepEqual(readJson(pi.file("pi-metrics/config.json")), { schema: 1 });
  const anthropic = nameOf(pi, "anthropic");
  assert.equal(nameOf(pi, "anthropic-sub-1"), `${anthropic} · Claude account 1`);
  assert.equal(nameOf(pi, "minimax-cn"), "MiniMax API (CN)");
  assert.deepEqual([claude(pi, "anthropic-sub-1").label, claude(pi, "anthropic-api-1").rank], ["Claude account 1", 1]);
  assert.equal(pi.extension.commands.size, 0);
});

test("a signed-in provider offers its next account in /login; signing in there adds it, and the one after it appears", async (t) => {
  const pi = await startSession(t, {
    "auth.json": { deepseek: apiKey("first") },
    ...config([], { labels: { deepseek: "DeepSeek (work)" } }),
  });
  assert.equal(nameOf(pi, "deepseek-api-2"), "DeepSeek (work) · API key 2");
  const seen = registrations(pi.runtime);
  await login(pi, "deepseek-api-2", "second");
  await until(() => nameOf(pi, "deepseek-api-3"), "the entry after it");
  assert.deepEqual(pi.config().accounts.channels, [
    { id: "deepseek-api-2", base: "deepseek", auth: "api_key", account: "API key 2" },
  ]);
  assert.equal((await pi.runtime.getAuth("deepseek-api-2")).auth.apiKey, "second");
  await pi.runtime.refresh({ allowNetwork: false });
  const available = async (id) => (await pi.runtime.getAvailable(id)).map(({ provider }) => provider);
  assert.deepEqual([...new Set(await available("deepseek-api-2"))], ["deepseek-api-2"]);
  assert.deepEqual(await available("deepseek-api-3"), [], "an entry nobody signed in to adds nothing to /model");
  assert.deepEqual(seen.sort(), ["+deepseek-api-2", "+deepseek-api-3"], "no other account is touched");
});

test("a sign-out takes the extra /login entry back, and a change that is no sign-in registers nothing", async (t) => {
  const team = { id: "deepseek-api-2", base: "deepseek", auth: "api_key", account: "Team" };
  const auth = { deepseek: apiKey("first"), "deepseek-api-2": apiKey("second") };
  const pi = await startSession(t, { "auth.json": auth, ...config([team]) });
  const seen = registrations(pi.runtime);
  pi.write({
    "auth.json": { ...auth, deepseek: apiKey("another key"), google: apiKey("other") },
    "unrelated.json": {},
  });
  await until(() => pi.runtime.getProvider("google-api-2"), "the same change to be processed");
  assert.deepEqual(seen, ["+google-api-2"]);
  await pi.runtime.logout("deepseek-api-2");
  await until(() => !pi.runtime.getProvider("deepseek-api-3"), "the entry to go");
  assert.match(nameOf(pi, "deepseek-api-2"), /· Team$/, "the account stays, ready to sign in again");
});

test("another Pi signing in and out updates the selector for a saved account without rebuilding providers", async (t) => {
  const team = { id: "deepseek-api-2", base: "deepseek", auth: "api_key", account: "Team" };
  const pi = await startSession(t, { ...config([team]), "auth.json": {} });
  await pi.runtime.refresh({ allowNetwork: false });
  const available = () => pi.runtime.getAvailableSnapshot().some((model) => model.provider === team.id);
  assert.equal(available(), false);
  const seen = registrations(pi.runtime);
  const refresh = t.mock.method(pi.runtime, "refresh");
  pi.write({ "auth.json": { [team.id]: apiKey("fixture") } });
  await until(available, "the saved account to appear in /model", { timeoutMs: 3000 });
  pi.write({ "auth.json": {} });
  await until(() => !available(), "the signed out account to leave /model", { timeoutMs: 3000 });
  assert.deepEqual(seen, []);
  assert.deepEqual(
    refresh.mock.calls.map(({ arguments: [options] }) => [options.providers, options.allowNetwork]),
    [
      [[team.id], false],
      [[team.id], false],
    ],
  );
});

test("OpenAI and Codex subscriptions keep the sign-in they were made with, also after a reload", async (t) => {
  const codex = { id: "openai-sub-2", base: "openai-codex", auth: "oauth", account: "Codex 2" };
  const auth = { openai: oauth("a"), "openai-codex": oauth("b"), "openai-sub-2": oauth("c") };
  const pi = await startSession(t, { "auth.json": auth, ...config([codex]) });
  const same = () => {
    for (const [id, base] of [
      ["openai-chatgpt-sub-2", "openai"],
      ["openai-sub-2", "openai-codex"],
    ]) {
      const facts = (provider) => [provider.baseUrl, provider.auth.oauth.name, provider.getModels()[0].api];
      assert.deepEqual(facts(pi.runtime.getProvider(id)), facts(pi.runtime.getProvider(base)));
    }
  };
  same();
  pi.write({ "auth.json": { ...auth, "openai-chatgpt-sub-2": oauth("d") } });
  await until(() => pi.runtime.getProvider("openai-chatgpt-sub-3"), "the third OpenAI entry");
  assert.deepEqual(
    pi.config().accounts.channels.map(({ id, base }) => [id, base]),
    [
      ["openai-sub-2", "openai-codex"],
      ["openai-chatgpt-sub-2", "openai"],
    ],
  );
  await pi.session.reload();
  same();
});

test("accounts copied into auth.json on another machine work from the first start, each with its own token", async (t) => {
  const pi = await startSession(t, {
    "auth.json": { "google-ai-ultra": oauth("ultra-1"), "google-sub-2": oauth("ultra-2") },
  });
  assert.deepEqual(pi.config().accounts.channels, [
    { id: "google-sub-2", base: "google-ai-ultra", auth: "oauth", account: "account 2" },
  ]);
  const base = nameOf(pi, "google-ai-ultra");
  assert.deepEqual(
    [nameOf(pi, "google-sub-2"), nameOf(pi, "google-sub-3")],
    [`${base} · account 2`, `${base} · account 3`],
  );
  await pi.runtime.refresh({ allowNetwork: false });
  const token = async (id) => (await pi.runtime.getAuth(id)).auth.headers.Authorization;
  assert.deepEqual([await token("google-ai-ultra"), await token("google-sub-2")], ["Bearer ultra-1", "Bearer ultra-2"]);
  assert.equal(pi.runtime.isUsingSubscription("google-sub-2"), true);
});

test("a Google AI Ultra account sends its own token and refreshes it with its own key, in its own slot", async (t) => {
  const { privateKey } = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
  const { kty, crv, x, y, d } = await crypto.subtle.exportKey("jwk", privateKey);
  const dpopKey = { kty, crv, x, y, d };
  const ultra = (number) => ({
    id: `google-sub-${number}`,
    base: "google-ai-ultra",
    auth: "oauth",
    account: `Ultra ${number}`,
  });
  const pi = await startSession(t, {
    "auth.json": {
      "google-sub-1": { ...oauth("stale"), expires: Date.now() - 60_000, dpopKey },
      "google-sub-2": { ...oauth("ultra-2"), dpopKey },
    },
    ...config([ultra(1), ultra(2)]),
  });
  await pi.runtime.refresh({ allowNetwork: false });
  const events = [
    { event_type: "step.start", index: 0, step: { type: "model_output" } },
    { event_type: "step.delta", index: 0, delta: { type: "text", text: "hello" } },
    { event_type: "step.stop", index: 0 },
    { event_type: "interaction.completed", interaction: { id: "i", status: "completed", usage: { total_tokens: 4 } } },
  ];
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const headers = new Headers(init.headers);
    calls.push({ url: String(url), headers, body: String(init.body) });
    if (String(url).includes("oauth2"))
      return Response.json({ access_token: "fresh", expires_in: 3600, token_type: "DPoP" });
    const stream = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
    return new Response(`${stream}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
  });
  const context = { messages: [{ role: "user", content: "hi", timestamp: 1 }] };
  for (const [id, token] of [
    ["google-sub-1", "fresh"],
    ["google-sub-2", "ultra-2"],
  ]) {
    const reply = await pi.runtime.complete(pi.runtime.getModel(id, "gemini-4-neon"), context);
    assert.deepEqual([reply.stopReason, reply.provider], ["stop", id], reply.errorMessage);
    assert.equal(calls.at(-1).headers.get("authorization"), `Bearer ${token}`);
  }
  const [refresh, ...requests] = calls;
  assert.equal(requests.length, 2, "one refresh, for the account whose token had expired");
  assert.equal(refresh.url, "https://oauth2.googleapis.com/token");
  assert.ok(refresh.headers.get("dpop"));
  assert.match(refresh.body, /refresh_token=refresh-stale/);
  await pi.runtime.settleCredentialWrites();
  const saved = readJson(pi.file("auth.json"));
  assert.deepEqual([saved["google-sub-1"].access, saved["google-sub-2"].access], ["fresh", "ultra-2"]);
  assert.deepEqual(saved["google-sub-1"].dpopKey, dpopKey);
});

test("accounts.enabled off registers no account and no extra entry", async (t) => {
  const off = config([byId("anthropic-sub-1")], { enabled: false });
  const pi = await startSession(t, { "auth.json": { deepseek: apiKey("first") }, ...off });
  assert.deepEqual([nameOf(pi, "anthropic-sub-1"), nameOf(pi, "deepseek-api-2")], [undefined, undefined]);
});

test("a standalone model-accounts.ts keeps its accounts; they are copied, so that deleting the file moves them here", async (t) => {
  const pi = await startSession(t, { "extensions/model-accounts.ts": STANDALONE }, { mode: "tui" });
  assert.equal(nameOf(pi, "anthropic-sub-1"), undefined);
  assert.deepEqual(
    pi.config().accounts.channels.map(({ id }) => id),
    ["anthropic-sub-1", "google-api-2"],
  );
  await until(() => pi.notices.length, "the start notice");
  assert.match(pi.notices[0].message, /model-accounts\.ts registers the account channels itself: delete it/);
});

test("an account removed from config.json leaves /model and /login with the next reload, and so do all when turned off", async (t) => {
  const channels = [byId("anthropic-sub-1"), byId("anthropic-api-1")];
  const pi = await startSession(t, config(channels));
  const listed = () => channels.map(({ id }) => Boolean(pi.runtime.getProvider(id)));
  assert.deepEqual(listed(), [true, true]);
  pi.write(config([channels[1]]));
  await pi.session.reload();
  assert.deepEqual(listed(), [false, true]);
  pi.write(config([channels[1]], { enabled: false }));
  await pi.session.reload();
  assert.deepEqual(listed(), [false, false]);
});

test("a Claude subscription in an account gets Pi's extra usage warning: once, in the terminal, and not for an API key", async (t) => {
  const channels = [byId("anthropic-sub-1"), byId("anthropic-sub-2"), byId("anthropic-api-1"), byId("anthropic-api-2")];
  const files = {
    ...config(channels),
    "auth.json": {
      "anthropic-sub-1": oauth("sk-ant-oat-1"),
      "anthropic-sub-2": oauth("sk-ant-oat-2"),
      "anthropic-api-1": apiKey("sk-ant-api-1"),
      "anthropic-api-2": apiKey("sk-ant-oat-in-a-key"),
    },
  };
  const warnings = ({ notices }) => notices.filter(({ message }) => message.startsWith("Anthropic subscription auth"));
  const pi = await startSession(t, files, { mode: "tui" });
  await pi.session.setModel(claude(pi, "anthropic-api-1"));
  assert.deepEqual(warnings(pi), []);
  await pi.session.setModel(claude(pi, "anthropic-sub-1"));
  await pi.session.setModel(claude(pi, "anthropic-sub-2"));
  const [{ message, level }, ...more] = warnings(pi);
  assert.match(message, /active on anthropic-sub-1\. Third-party harness usage draws from extra usage/);
  assert.deepEqual([level, more], ["warning", []]);
  const key = await startSession(t, files, { mode: "tui" });
  await key.session.setModel(claude(key, "anthropic-api-2"));
  await until(() => warnings(key).length, "the warning for a subscription token kept as a key");
  const silenced = { mode: "tui", settings: { warnings: { anthropicExtraUsage: false } } };
  for (const options of [{}, silenced]) {
    const quiet = await startSession(t, files, options);
    await quiet.session.setModel(claude(quiet, "anthropic-sub-1"));
    await nextTurn();
    assert.deepEqual(warnings(quiet), []);
  }
});
