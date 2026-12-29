import assert from "node:assert/strict";
import test from "node:test";
import { createModels } from "@earendil-works/pi-ai";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { apiKey } from "../support/accounts.mjs";
import { openAccounts } from "../support/registered.mjs";

const HOUR = 3_600_000;
const account = (id, base) => ({ id, base, auth: "api_key", account: id });
const DEEPSEEK = ["deepseek-api-2", "deepseek-api-3"];
/** A model pi.dev lists that this Pi was not built with. */
const NEW = {
  id: "deepseek-from-pi-dev",
  api: "openai-completions",
  name: "New",
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  baseUrl: "http://127.0.0.1:1",
  reasoning: false,
  contextWindow: 4096,
  maxTokens: 512,
};
const published = (models = [NEW]) => Response.json(models, { headers: { "last-modified": new Date().toUTCString() } });
const copy = (provider, checkedAt) => ({ models: [{ ...NEW, provider }], lastModified: Date.now(), checkedAt });

/** Pi's model collection with these accounts, over the slots of a models-store.json. */
async function setup(t, ids, base, stored = {}) {
  const auth = Object.fromEntries(ids.map((id) => [id, apiKey(`key-of-${id}`)]));
  const channels = ids.map((id) => account(id, base));
  const opened = await openAccounts(t, { channels, auth, "models-store.json": stored });
  const saved = new Map(Object.entries(stored));
  const models = createModels({
    credentials: { read: async (id) => auth[id] },
    modelsStore: { read: async (id) => saved.get(id), write: async (id, entry) => void saved.set(id, entry) },
  });
  for (const id of ids) models.setProvider(opened.provider(id));
  const has = (id, model = NEW.id) => Boolean(models.getModel(id, model));
  return { ...opened, models, saved, has };
}

/** The network: `answer` gets each request, and may keep it waiting. */
function network(t, answer) {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    requests.push({ url: String(url), signal: init.signal, key: new Headers(init.headers).get("authorization") });
    return answer(String(url), init, requests.length);
  });
  return requests;
}

test("a provider's accounts ask pi.dev once for all of them, and one of them stores the answer", async (t) => {
  const { models, saved, has } = await setup(t, DEEPSEEK, "deepseek");
  const requests = network(t, () => published());
  const { errors } = await models.refresh({ allowNetwork: true });
  assert.deepEqual([...errors], []);
  assert.equal(requests.length, 1);
  assert.match(requests[0].url, /^https:\/\/pi\.dev\/api\/models\/providers\/deepseek\?/);
  assert.equal(requests[0].key, null, "no key goes to pi.dev");
  assert.deepEqual(
    DEEPSEEK.map((id) => has(id)),
    [true, true],
  );
  assert.equal(models.getModel(DEEPSEEK[1], NEW.id).provider, DEEPSEEK[1]);
  assert.deepEqual(
    [...saved.values()].flatMap((entry) => entry.models.map(({ provider }) => provider)),
    ["deepseek"],
  );
  await models.refresh({ allowNetwork: true });
  assert.equal(requests.length, 1, "not again within Pi's interval");
});

test("a copy that any slot holds serves every account from the start, and counts as checked for all", async (t) => {
  const stored = { deepseek: copy("deepseek", Date.now() - HOUR), "deepseek-api-3": { models: "damaged" } };
  const { models, has, model } = await setup(t, DEEPSEEK, "deepseek", stored);
  const requests = network(t, () => published());
  assert.ok(model(DEEPSEEK[0], NEW.id), "when it is registered, before any refresh");
  await models.refresh({ allowNetwork: true });
  assert.deepEqual([requests.length, has(DEEPSEEK[1])], [0, true]);
  const old = await setup(t, DEEPSEEK, "deepseek", { "deepseek-api-3": copy("deepseek", Date.now() - 5 * HOUR) });
  await old.models.refresh({ allowNetwork: true });
  assert.equal(requests.length, 1, "after Pi's interval it is asked again");
});

test("a models-store.json larger than a plugin config is read", async (t) => {
  const filler = Array.from({ length: 2_000 }, (_, n) => ({
    ...NEW,
    id: `filler-${n}`,
    provider: "zai",
    name: "x".repeat(200),
  }));
  const { model } = await setup(t, DEEPSEEK, "deepseek", {
    zai: { models: filler, checkedAt: Date.now() },
    deepseek: copy("deepseek", Date.now()),
  });
  assert.ok(model(DEEPSEEK[0], NEW.id));
});

test("a refresh that another one replaces before it can store the list leaves that to the next account", async (t) => {
  const { provider } = await setup(t, DEEPSEEK, "deepseek");
  network(t, () => published());
  const stored = [];
  const refresh = (id, current) =>
    provider(id).refreshModels({
      allowNetwork: true,
      signal: new AbortController().signal,
      publish: async ({ persist }) => {
        if (current && persist) stored.push(id);
        return current;
      },
    });
  await refresh(DEEPSEEK[0], false);
  assert.deepEqual(stored, []);
  await refresh(DEEPSEEK[1], true);
  assert.deepEqual(stored, [DEEPSEEK[1]]);
});

test("only a host-approved publication can replace a shared catalog", async (t) => {
  const { provider, has } = await setup(t, DEEPSEEK, "deepseek");
  const [first, second] = DEEPSEEK;
  const next = { ...NEW, id: "accepted" };
  const requests = network(t, (_url, _init, count) => published([count === 1 ? NEW : next]));
  const rejected = [];
  await provider(first).refreshModels({
    allowNetwork: true,
    signal: new AbortController().signal,
    publish: async ({ persist }) => {
      if (persist) rejected.push(persist);
      return false;
    },
  });
  assert.equal(rejected.length, 1);
  assert.equal(has(second), false);
  await provider(second).refreshModels({
    allowNetwork: true,
    signal: new AbortController().signal,
    publish: async ({ persist, update }) => {
      assert.equal(has(first), false);
      assert.equal(persist.models[0].id, next.id);
      update();
      return true;
    },
  });
  assert.equal(requests.length, 2, "no live sibling was waiting to save the rejected request");
  assert.equal(has(first, next.id), true);
  assert.equal(has(second), false);
});

test("a cache-only refresh that Pi rejects can be restored by the next live account", async (t) => {
  const { provider, has } = await setup(t, DEEPSEEK, "deepseek");
  const stored = copy("deepseek", Date.now());
  for (const [index, id] of DEEPSEEK.entries()) {
    await provider(id).refreshModels({
      stored,
      allowNetwork: false,
      signal: new AbortController().signal,
      publish: async ({ update }) => {
        if (index) update();
        return index === 1;
      },
    });
    assert.equal(has(DEEPSEEK[0]), index === 1);
  }
});

test("one account's storage error is reported without losing the publication for a waiting sibling", async (t) => {
  const { provider, has } = await setup(t, DEEPSEEK, "deepseek");
  const requests = network(t, () => published());
  const results = await Promise.allSettled(
    DEEPSEEK.map((id, index) =>
      provider(id).refreshModels({
        allowNetwork: true,
        signal: new AbortController().signal,
        publish: async ({ persist, update }) => {
          if (!persist) return true;
          if (!index) throw new Error("storage error");
          update();
          return true;
        },
      }),
    ),
  );
  assert.deepEqual(
    results.map(({ status }) => status),
    ["rejected", "fulfilled"],
  );
  assert.match(results[0].reason.message, /storage error/);
  assert.deepEqual([requests.length, has(DEEPSEEK[1])], [1, true]);
});

test("a cancellation during publication leaves the shared request to a waiting account", async (t) => {
  const { provider, has } = await setup(t, DEEPSEEK, "deepseek");
  const requests = network(t, () => published());
  const first = new AbortController();
  const attempts = [];
  await Promise.all(
    DEEPSEEK.map((id, index) =>
      provider(id).refreshModels({
        allowNetwork: true,
        signal: index ? new AbortController().signal : first.signal,
        publish: async ({ persist, update }) => {
          if (!persist) return true;
          attempts.push(id);
          if (!index) {
            first.abort();
            throw first.signal.reason;
          }
          update();
          return true;
        },
      }),
    ),
  );
  assert.deepEqual(attempts, DEEPSEEK);
  assert.deepEqual([requests.length, has(DEEPSEEK[1])], [1, true]);
});

test("an account that gives up leaves the request to the others; without any it is cancelled", async (t) => {
  const { models, has, saved } = await setup(t, DEEPSEEK, "deepseek");
  const answers = [];
  const requests = network(
    t,
    (_url, { signal }) =>
      new Promise((resolve, reject) => {
        answers.push(resolve);
        signal.addEventListener("abort", () => reject(signal.reason));
      }),
  );
  const refresh = () =>
    DEEPSEEK.map((id) => {
      const controller = new AbortController();
      const options = { allowNetwork: true, providers: [id], signal: controller.signal };
      return { done: models.refresh(options), giveUp: () => controller.abort() };
    });
  const [first, second] = refresh();
  await until(() => requests.length, "the request");
  first.giveUp();
  assert.equal((await first.done).aborted, true, "it does not wait any longer");
  answers[0](published());
  assert.deepEqual([...(await second.done).errors], []);
  assert.deepEqual([requests.length, has(DEEPSEEK[1]), saved.has(DEEPSEEK[1])], [1, true, true]);
  saved.clear();
  const others = await setup(t, DEEPSEEK, "deepseek");
  for (const id of DEEPSEEK) models.setProvider(others.provider(id));
  const both = refresh();
  await until(() => requests.length === 2, "the second request");
  for (const { giveUp } of both) giveUp();
  await Promise.all(both.map(({ done }) => done));
  assert.equal(requests[1].signal.aborted, true);
});

test("when pi.dev does not answer, one account says so and all keep the models they have", async (t) => {
  const { models, has } = await setup(t, DEEPSEEK, "deepseek", { deepseek: copy("deepseek", Date.now() - 5 * HOUR) });
  network(t, () => new Response(null, { status: 400 }));
  const { errors } = await models.refresh({ allowNetwork: true });
  assert.equal(errors.size, 1);
  assert.deepEqual(
    DEEPSEEK.map((id) => has(id)),
    [true, true],
  );
});

test("each OpenRouter key has its own models, limits and prices, also offline later", async (t) => {
  const ids = ["openrouter-api-2", "openrouter-api-3"];
  const { models, saved } = await setup(t, ids, "openrouter");
  const listed = models
    .getModels(ids[0])
    .slice(0, 2)
    .map(({ id }) => id);
  network(t, (url, init) => {
    if (new URL(url).host === "pi.dev") return new Response(null, { status: 404 });
    assert.equal(url, "https://openrouter.ai/api/v1/models/user");
    const key = new Headers(init.headers).get("authorization");
    const index = ids.findIndex((id) => key === `Bearer key-of-${id}`);
    const top_provider = { max_completion_tokens: 100 + index };
    const pricing = { prompt: index ? "0.000002" : "0.000001" };
    return Response.json({ data: [{ id: listed[index], context_length: 1234 + index, top_provider, pricing }] });
  });
  const check = (current) => {
    for (const [index, id] of ids.entries()) {
      const [own, ...more] = current.getModels(id);
      assert.deepEqual(
        [own.id, own.provider, own.contextWindow, own.maxTokens, own.cost.input, more],
        [listed[index], id, 1234 + index, 100 + index, 1 + index, []],
      );
    }
  };
  assert.deepEqual([...(await models.refresh({ allowNetwork: true })).errors], []);
  check(models);
  const later = await setup(t, ids, "openrouter", Object.fromEntries(saved));
  await later.models.refresh({ allowNetwork: false });
  check(later.models);
});

test("old OpenRouter image catalogs use chat completions; modern mixed catalogs keep both APIs per account", async (t) => {
  const ids = ["openrouter-api-2", "openrouter-api-3"];
  const old = { ...NEW, type: "image", id: "old", api: "openrouter-images", output: ["image"] };
  const current = { ...old, id: "current", api: "openrouter-chat-images" };
  const stored = Object.fromEntries(
    ids.map((provider, index) => [
      provider,
      { models: (index ? [old, current] : [old]).map((model) => ({ ...model, provider })) },
    ]),
  );
  const { models, provider } = await setup(t, ids, "openrouter", stored);
  await models.refresh({ allowNetwork: false });
  assert.deepEqual(
    ids.map((id) =>
      provider(id)
        .getAllModels()
        .map(({ api }) => api),
    ),
    [["openrouter-chat-images"], ["openrouter-images", "openrouter-chat-images"]],
  );
});

test("after the last waiter cancels, a fresh account never joins the abandoned request", async (t) => {
  const { provider } = await setup(t, DEEPSEEK, "deepseek");
  const first = Promise.withResolvers();
  let calls = 0;
  network(t, () => (++calls === 1 ? first.promise : published()));
  const ask = (id, signal) => provider(id).refreshModels({ allowNetwork: true, signal, publish: async () => true });
  const controller = new AbortController();
  const abandoned = ask(DEEPSEEK[0], controller.signal);
  await until(() => calls === 1, "the first request");
  controller.abort();
  const second = ask(DEEPSEEK[1], new AbortController().signal);
  await abandoned;
  await new Promise((resolve) => setImmediate(resolve));
  first.resolve(published());
  await second;
  assert.equal(calls, 2);
});

test("a corrupt cached model never replaces a usable model or enters its account", async (t) => {
  const [first] = DEEPSEEK;
  const saved = copy("deepseek", Date.now());
  saved.models.push({ id: "broken-cache", provider: "deepseek", api: "openai-completions", name: 99, input: "text" });
  const { model } = await setup(t, DEEPSEEK, "deepseek", { deepseek: saved });
  assert.equal(model(first, "broken-cache"), undefined);
  assert.ok(model(first, NEW.id));
});
test("a rejected publication passes the shared catalog to another account already waiting", async (t) => {
  const { provider, has } = await setup(t, DEEPSEEK, "deepseek");
  const requests = network(t, () => published());
  let attempts = 0;
  const refresh = (id) =>
    provider(id).refreshModels({
      allowNetwork: true,
      signal: new AbortController().signal,
      publish: async ({ persist, update }) => {
        if (!persist) return true;
        attempts++;
        await Promise.resolve();
        assert.equal(has(id), false, "not visible before the winning update runs");
        if (attempts > 1) update();
        return attempts > 1;
      },
    });
  await Promise.all(DEEPSEEK.map(refresh));
  assert.deepEqual([attempts, requests.length, has(DEEPSEEK[0])], [2, 1, true]);
});
