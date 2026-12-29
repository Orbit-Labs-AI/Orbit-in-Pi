import assert from "node:assert/strict";
import test from "node:test";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { Alias } from "../../src/accounts/alias.ts";
import { loadBuiltins } from "../../src/accounts/builtins.ts";
import { CHANNELS, oauth, ORDERED } from "../support/accounts.mjs";
import { fakeBase, mirrorOf, openAccounts } from "../support/registered.mjs";

const LABELS = { "minimax-cn": "MiniMax API (CN)" };
const USAGE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { total: 0 } };

const reply = (provider) => ({ role: "assistant", provider, api: "x", model: "m", content: [], usage: USAGE });
/** The providers of the assistant's messages in a context. */
const repliers = ({ messages }) => messages.map(({ provider }) => provider);

test("loading providers retires the private runtime even if extraction fails", async (t) => {
  const create = ModelRuntime.create.bind(ModelRuntime);
  let disposed = 0;
  let broken = false;
  t.mock.method(ModelRuntime, "create", async (options) => {
    const runtime = await create(options);
    const dispose = runtime.dispose.bind(runtime);
    if (broken)
      runtime.getProviders = () => {
        throw new Error("provider failure");
      };
    runtime.dispose = async () => {
      await dispose();
      await Promise.resolve();
      disposed++;
    };
    return runtime;
  });
  const provider = (await loadBuiltins()).get("deepseek");
  assert.equal(disposed, 1);
  assert.ok(provider.getModels().every((model) => model.provider === "deepseek"));
  broken = true;
  await assert.rejects(loadBuiltins(), /provider failure/);
  assert.equal(disposed, 2);
});

test("a request looks up its sibling accounts once and the next request sees newly added accounts", () => {
  const siblings = ["fakeco-api-1"];
  let reads = 0;
  const alias = new Alias("fakeco-api-1", "fakeco", () => {
    reads++;
    return siblings;
  });
  const history = { messages: ["fakeco-api-1", "fakeco-api-2", "another"].map(reply) };
  assert.deepEqual(repliers(alias.context(history)), ["fakeco", "fakeco-api-2", "another"]);
  assert.equal(reads, 1);
  siblings.push("fakeco-api-2");
  assert.deepEqual(repliers(alias.context(history)), ["fakeco", "fakeco", "another"]);
  assert.equal(reads, 2);
  assert.deepEqual(repliers(history), ["fakeco-api-1", "fakeco-api-2", "another"]);
});

test("accounts register in list order under their base's name in /login, then the names the user gave built-ins", async (t) => {
  const { log, provider, accounts } = await openAccounts(t, { channels: CHANNELS, labels: LABELS });
  assert.deepEqual(accounts.problems, []);
  assert.deepEqual(
    log,
    [...ORDERED, "minimax-cn"].map((id) => `+${id}`),
  );
  const anthropic = (await loadBuiltins()).get("anthropic").name;
  assert.equal(provider("anthropic-sub-2").name, `${anthropic} · Claude account 2`);
  assert.deepEqual(provider("minimax-cn"), { name: "MiniMax API (CN)" });
});

test("an account's models carry its name and rank below the same models of earlier accounts", async (t) => {
  const { model, provider } = await openAccounts(t, { channels: CHANNELS });
  const opus = (id) => model(id, "claude-opus-5-5");
  assert.deepEqual(
    ["anthropic-sub-1", "anthropic-sub-2", "anthropic-api-2"].map((id) => [opus(id).label, opus(id).rank]),
    [
      ["Claude account 1", undefined],
      ["Claude account 2", 1],
      ["Claude account 2 API", 3],
    ],
  );
  assert.equal(opus("anthropic-api-2").provider, "anthropic-api-2");
  assert.equal(model("kimi-api-2", "k3.1-pro").label, undefined, "a name that is only the id adds nothing");
  assert.equal(
    model("anthropic-sub-2", "claude-fable-5-2").compat.allowedFallbackModels[0].provider,
    "anthropic-sub-2",
    "refusal fallbacks stay with the account that pays",
  );
  assert.deepEqual(model("google-api-1", "gemini-4-neon").thinkingLevelMap.max, null, "the base's levels stay exact");
  const kinds = (id) => Object.keys(provider(id).auth);
  assert.deepEqual([kinds("anthropic-sub-2"), kinds("anthropic-api-1")], [["oauth"], ["apiKey"]]);
});

test("only what changed is registered again, and leaving takes every provider back once", async (t) => {
  const { accounts, log, signIn, provider } = await openAccounts(t, {
    channels: CHANNELS.slice(0, 3),
    labels: LABELS,
    auth: { anthropic: oauth("a") },
  });
  const steps = async (change) => {
    log.length = 0;
    change?.();
    await accounts.apply();
    return [...log];
  };
  assert.deepEqual(await steps(), []);
  const signedIn = { anthropic: oauth("a"), "anthropic-sub-1": oauth("b"), "anthropic-sub-2": oauth("c") };
  assert.deepEqual(await steps(() => signIn(signedIn)), ["+anthropic-sub-4"], "the next account's /login entry");
  assert.match(provider("anthropic-sub-4").name, /· account 4$/);
  assert.ok(provider("anthropic-sub-4").auth.oauth.isSubscription);
  assert.deepEqual(await steps(() => signIn({ ...signedIn, "anthropic-sub-1": oauth("refreshed") })), []);
  assert.deepEqual(await steps(() => signIn('{"anthropic": {"type": "oau')), [], "a file Pi is just writing");
  assert.deepEqual(await steps(() => signIn({ ...signedIn, "anthropic-sub-2": undefined })), ["-anthropic-sub-4"]);
  log.length = 0;
  accounts.withdraw();
  accounts.withdraw();
  assert.deepEqual(log.toSorted(), ["-anthropic-api-1", "-anthropic-sub-1", "-anthropic-sub-2", "-minimax-cn"]);
  signIn(signedIn);
  await accounts.apply();
  assert.equal(log.length, 4, "nothing comes back after that");
});

test("whenever a session ends, none of its providers stays or comes later", async (t) => {
  for (let steps = 0; steps < 25; steps++) {
    const { accounts, log, signIn, provider } = await openAccounts(t, { channels: CHANNELS.slice(0, 1) });
    signIn({ anthropic: oauth("a"), "anthropic-sub-1": oauth("b"), deepseek: oauth("c") });
    const applying = accounts.apply();
    for (let step = 0; step < steps; step++) await undefined;
    accounts.withdraw();
    await applying;
    const left = log.map((change) => change.slice(1)).filter((id) => provider(id));
    assert.deepEqual(left, [], `ended after ${steps} steps`);
  }
});

test("an account whose base is unknown or has no such sign-in is a problem of its own, not a failed start", async (t) => {
  const account = (id, base, auth) => ({ id, base, auth, account: id });
  const { accounts, log } = await openAccounts(t, {
    channels: [
      account("nope-api-1", "nope", "api_key"),
      account("deepseek-sub-1", "deepseek", "oauth"),
      account("deepseek-api-1", "deepseek", "api_key"),
    ],
  });
  assert.deepEqual(accounts.problems, [
    "Account channel nope-api-1 could not be registered: nope is not a built-in provider",
    "Account channel deepseek-sub-1 could not be registered: deepseek has no subscription login",
  ]);
  assert.deepEqual(log, ["+deepseek-api-1"]);
});

test("the base gets requests and earlier replies under its own id, and its reply comes back as the account's", async (t) => {
  const seen = [];
  const model = { id: "fake-1", name: "Fake 1", api: "openai-completions", provider: "fakeco", baseUrl: "", input: [] };
  const answer = (request, context) => {
    seen.push([request.provider, repliers(context)]);
    const stream = createAssistantMessageEventStream();
    const message = { ...reply(request.provider), stopReason: "stop" };
    stream.push({ type: "start", partial: message });
    stream.push({ type: "done", reason: "stop", message });
    stream.end(message);
    return stream;
  };
  const base = fakeBase({ getModels: () => [model], stream: answer, streamSimple: answer });
  const { provider } = await mirrorOf(t, base, { id: "fakeco-api-1", siblings: ["fakeco-api-1", "fakeco-api-2"] });
  const [own] = provider.getModels();
  assert.equal(own.provider, "fakeco-api-1");
  const context = { messages: ["fakeco", "fakeco-api-1", "fakeco-api-2", "anthropic-sub-1"].map(reply) };
  for (const send of [provider.stream, provider.streamSimple]) {
    const stream = send(own, context);
    const replied = [];
    for await (const event of stream) replied.push((event.partial ?? event.message).provider);
    assert.deepEqual([...replied, (await stream.result()).provider], Array(3).fill("fakeco-api-1"));
  }
  const history = ["fakeco", "fakeco", "fakeco", "anthropic-sub-1"];
  assert.deepEqual(seen, Array(2).fill(["fakeco", history]), "all accounts of the base read as one");
});

test("OpenAI gets only the account's own replies as its own: another organization's reasoning is refused", async (t) => {
  let seen;
  const streamSimple = (_model, context) => {
    seen = repliers(context);
    const stream = createAssistantMessageEventStream();
    stream.end(reply("openai"));
    return stream;
  };
  const siblings = ["openai-api-2", "openai-api-3"];
  const { provider } = await mirrorOf(t, fakeBase({ id: "openai", streamSimple }), { id: "openai-api-2", siblings });
  const model = { id: "m", provider: "openai-api-2", api: "openai-responses" };
  await provider.streamSimple(model, { messages: ["openai", "openai-api-2", "openai-api-3"].map(reply) }).result();
  assert.deepEqual(seen, ["openai (another account)", "openai", "openai-api-3"]);
});

test("images, decisions and deferred replies go through the base, too, and what it cannot do is not offered", async (t) => {
  const seen = [];
  const answer = (model) => {
    seen.push(model.provider);
    return { provider: model.provider };
  };
  const base = fakeBase({
    generateImages: answer,
    classify: answer,
    cancelDeferred: answer,
    fetchDeferred(model) {
      const stream = createAssistantMessageEventStream();
      stream.push({ type: "done", reason: "stop", message: answer(model) });
      stream.end();
      return stream;
    },
  });
  const { provider } = await mirrorOf(t, base);
  const model = { provider: provider.id, id: "m", api: "fixture" };
  assert.equal((await provider.generateImages(model, {})).provider, provider.id);
  assert.equal((await provider.classify(model, {})).provider, provider.id);
  assert.equal((await provider.fetchDeferred(model, {}).result()).provider, provider.id);
  await provider.cancelDeferred(model, {});
  assert.deepEqual(seen, Array(4).fill("fakeco"));
  const plain = (await mirrorOf(t, fakeBase())).provider;
  for (const operation of ["generateImages", "classify", "fetchDeferred", "cancelDeferred", "refreshModels"])
    assert.equal(plain[operation], undefined, operation);
});

test("a malformed account cannot replace a built-in or take the decision model's slot", async (t) => {
  const ids = ["deepseek", "google-decisions"];
  const channels = ids.map((id) => ({ id, base: "google", auth: "api_key", account: "Not ours" }));
  const { provider, accounts } = await openAccounts(t, { channels, labels: { "google-decisions": "Not ours either" } });
  for (const id of ids) {
    assert.equal(provider(id)?.name, undefined);
    assert.ok(!accounts.owned.includes(id));
    assert.ok(accounts.problems.some((p) => p.includes(id)));
  }
});

test("a stored channel that cannot use its base's login is not an owned provider", async (t) => {
  const channels = [
    { id: "openai-codex-api-2", base: "openai-codex", auth: "api_key" },
    { id: "deepseek-sub-1", base: "deepseek", auth: "oauth" },
  ];
  const opened = await openAccounts(t, { channels });
  assert.deepEqual(opened.accounts.owned, []);
  assert.equal(opened.provider(channels[0].id), undefined);
  assert.equal(opened.accounts.problems.length, 2);
});

test("account names and custom provider labels cannot steer the terminal", async (t) => {
  const [first] = CHANNELS;
  const { provider, model } = await openAccounts(t, {
    channels: [{ ...first, account: "Ops\u202eTeam\n1" }],
    labels: { anthropic: "\x1b[31mMain\x1b[0m" },
  });
  assert.equal(provider(first.id).name, "Main · Ops Team 1");
  assert.equal(model(first.id, "claude-opus-5-5").label, "Ops Team 1");
  assert.equal(provider("anthropic").name, "Main");
});
