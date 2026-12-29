import assert from "node:assert/strict";
import test from "node:test";
import { calculateCost } from "@earendil-works/pi-ai";
import { SessionUsage } from "../../src/engine/session-usage.ts";
import {
  isAntigravity,
  isGoogleSubscription,
  isPlaceholder,
  isPlanPrice,
  isSubscription,
} from "../../src/usage/billing.ts";
import { activeRates, priceTokens } from "../../src/usage/catalog.ts";
import { chargeFor, cleanUsage, partCost, pricedTotals } from "../../src/usage/cost.ts";
import { emptyTotals, equivalentNote } from "../../src/usage/totals.ts";
import {
  catalogOf,
  close,
  entry,
  FREE,
  modelRegistry,
  NO_COST,
  OPUS,
  replyEntry,
  SONNET,
  tokens,
} from "../support/pricing.mjs";

const MARKER = "orbit.pi-metrics.usage.v1";
const NEON = { input: 3, output: 15, cacheRead: 0.15, cacheWrite: 0 };
const TIERED = {
  input: 2,
  output: 12,
  cacheRead: 0.2,
  cacheWrite: 0,
  tiers: [{ inputTokensAbove: 200_000, input: 4, output: 18, cacheRead: 0.4, cacheWrite: 0 }],
};
const GOOGLE = {
  "google/gemini-4-neon": NEON,
  "google/gemini-4-carbon": { ...NEON, input: 2 },
  "google/gemini-3.8-flash": { ...NEON, input: 0.75 },
  "google/gemini-3.1-pro-preview": TIERED,
  "anthropic/claude-opus-5-5": OPUS,
};

test("a plan's model is estimated at its maker's API rates under every name it goes by", () => {
  const catalog = catalogOf({ ...GOOGLE, "antigravity/gemini-4-neon": FREE, "google-ai-ultra/gemini-4-carbon": FREE });
  const input = (provider, model, api) => catalog.estimate({ provider, model, api })?.input;
  for (const [provider, model, api, expected] of [
    ["antigravity", "gemini-4-neon", "agy-bridge", 3],
    ["orbit-agy", "gemini-4-neon", "orbit-agy-acp", 3],
    ["antigravity-2", "gemini-4-neon-xhigh", undefined, 3],
    ["antigravity", "gemini-pro-orchestrator-neon", undefined, 3],
    ["antigravity", "gemini-pro-orchestrator", undefined, 2],
    ["orbit-agy", "gemini-flash-worker-agy", undefined, 0.75],
    ["antigravity", "gemini-3-8-flash", undefined, 0.75],
    ["antigravity", "gemini-3-1-pro", undefined, 2],
    ["antigravity", "google/claude-opus-5-5-high", undefined, 5],
    ["google-ai-ultra", "gemini-4-carbon", "google-interactions", 2],
    ["google-sub-2", "gemini-4-neon", undefined, 3],
  ])
    assert.equal(input(provider, model, api), expected, `${provider}/${model}`);
  assert.equal(input("antigravity", "gemini-9-unknown"), undefined);
});

test("a free or local model stays free, also one that has a paid model's name", () => {
  const catalog = catalogOf({ ...GOOGLE, "llama.cpp/gemini-4-neon": FREE, "custom/qwen3.8-27b": FREE });
  for (const [provider, model] of [
    ["llama.cpp", "gemini-4-neon"],
    ["custom", "qwen3.8-27b"],
    ["ollama", "gemini-4-neon"],
  ]) {
    assert.equal(catalog.estimate({ provider, model }), undefined);
    assert.equal(chargeFor(tokens({ input: 1e6 }), { provider, model }, catalog).totals.cost, 0);
  }
});

test("a provider Pi signed in to with a subscription is a plan, whatever it is called", () => {
  const signedIn = (oauth) => ({
    isUsingOAuth: () => oauth,
    getProvider: (id) => (id === "acme" ? { auth: { oauth: { isSubscription: true } } } : undefined),
  });
  const catalog = catalogOf({ "google/gemini-4-neon": NEON, "acme/gemini-4-neon": FREE }, signedIn(true));
  assert.equal(catalog.estimate({ provider: "acme", model: "gemini-4-neon" })?.input, 3);
  assert.equal(isSubscription({ provider: "acme" }, modelRegistry([], signedIn(true))), true);
  assert.equal(isSubscription({ provider: "acme" }, modelRegistry([], signedIn(false))), false, "used with an API key");
});

test("plans are known by the names of their providers, also when nobody is signed in any more", () => {
  const plans = [
    "openai-codex",
    "openai-sub-2",
    "google-ai-ultra",
    "google-sub-2",
    "kimi-coding",
    "kimi-api-2",
    "anthropic-sub-1",
  ];
  for (const provider of plans) assert.equal(isSubscription({ provider }), true, provider);
  for (const provider of ["openai-api-1", "google-api-1", "google", "anthropic", ""])
    assert.equal(isSubscription({ provider }), false, provider);
  assert.equal(isGoogleSubscription("custom", "google-interactions"), true);
  for (const [provider, api] of [
    ["antigravity"],
    ["antigravity-2"],
    ["orbit-agy-staging"],
    ["custom", "orbit-agy-acp"],
    ["custom", "agy-bridge"],
  ])
    assert.equal(isAntigravity(provider, api), true, `${provider} ${api}`);
  assert.equal(isAntigravity("custom", "antigravity"), false, "an api of that name is no bridge");
  // Claude's subscriptions draw on paid extra usage outside Claude's own programs.
  assert.equal(isPlanPrice({ provider: "anthropic-sub-1" }), false);
  assert.equal(isPlanPrice({ provider: "openai-sub-1" }), true);
});

test("single-request estimates match Pi across tiers, image tokens and hour-long writes", () => {
  for (const cost of [SONNET, { ...TIERED, imageOutput: 60 }]) {
    for (const input of [1, 199_000, 199_001, 300_000]) {
      for (const imageOutput of [undefined, 0, 80]) {
        const usage = tokens({ input, cacheRead: 100, cacheWrite: 900, cacheWrite1h: 400, output: 100, imageOutput });
        const { totalFromProvider: _, ...expected } = calculateCost({ cost }, structuredClone(usage));
        assert.deepEqual(priceTokens(usage, cost), expected);
        assert.deepEqual(usage.cost, NO_COST);
      }
    }
  }
});

test("a tier follows the prompt of one request, and usage summed over several the average one", () => {
  const usage = tokens({ input: 100_000, output: 10_000, cacheRead: 150_000 });
  close(priceTokens(usage, TIERED).total, 0.4 + 0.18 + 0.06);
  assert.equal(activeRates(TIERED, 200_000).tierAbove, null, "the tier begins above its limit");
  assert.equal(activeRates(TIERED, 200_001).tierAbove, 200_000);
  const catalog = catalogOf({ "google/gemini-4-neon": TIERED });
  const spent = { ...emptyTotals(), input: 300_000, totalTokens: 300_000 };
  const cost = (turns) => pricedTotals(spent, { provider: "antigravity", model: "gemini-4-neon", turns }, catalog).cost;
  close(cost(1), 1.2, "one request of 300k");
  close(cost(10), 0.6, "ten requests of 30k");
});

test("text of a model that draws is priced as text, and only its images as images", () => {
  const draws = { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 0, imageOutput: 100 };
  const catalog = catalogOf({ "google/gemini-image-pro": draws, "openrouter/flux-2": { ...FREE, imageOutput: 40 } });
  const billing = { provider: "antigravity", model: "gemini-image-pro" };
  const usage = tokens({ input: 1000, output: 500, imageOutput: 100 });
  close(chargeFor(usage, billing, catalog).cost.output, 0.014, "400 text tokens and 100 of an image");
  assert.equal(cleanUsage({ ...usage, imageOutput: 999 }).imageOutput, undefined, "no part is larger than the whole");
  const part = {
    provider: "google",
    model: "gemini-image-pro",
    role: null,
    ...FREE,
    output: 1e6,
    reasoning: 0,
    costUsd: null,
  };
  close(partCost(part, catalog).total, 10, "a declared part is text");
  assert.equal(
    catalog.rates({ provider: "openrouter", model: "flux-2" })?.imageOutput,
    40,
    "a model that only draws has a price",
  );
});

test("a write that lives an hour costs twice the input rate", () => {
  close(priceTokens(tokens({ cacheWrite: 1e6, cacheWrite1h: 400_000 }), SONNET).cacheWrite, 0.6 * 3.75 + 0.4 * 6);
});

test("the price the provider reports is the price, also when it is nothing", () => {
  const catalog = catalogOf(GOOGLE);
  const billing = { provider: "antigravity", model: "gemini-4-neon" };
  const charge = (cost) => chargeFor(tokens({ input: 1e6, cost: { ...NO_COST, ...cost } }), billing, catalog);
  assert.deepEqual([charge({}).totals.cost, charge({}).source], [3, "fallback"]);
  assert.deepEqual(
    [charge({ totalFromProvider: true }).totals.cost, charge({ totalFromProvider: true }).source],
    [0, "provider"],
  );
  assert.deepEqual([charge({ total: 0.5 }).totals.cost, charge({ total: 0.5 }).source], [0.5, "catalog"]);
  assert.equal(
    charge({ total: 0.5, totalFromProvider: true }).totals.equivalentCost,
    undefined,
    "a bill is no estimate",
  );
  assert.equal(chargeFor(tokens({ input: 1 }), undefined, catalog).source, "unknown");
});

test("what a plan's usage would cost is marked wherever it is added to money that was paid", () => {
  const usage = new SessionUsage(catalogOf({ "google/m": NEON }));
  const paid = { ...NO_COST, total: 1 };
  const providers = [
    "openai-sub-1",
    "openai-codex",
    "google-sub-2",
    "kimi-sub-1",
    "anthropic-sub-1",
    "anthropic",
    "openai-api-1",
  ];
  for (const provider of providers)
    usage.add(replyEntry({ provider, model: "m", usage: tokens({ input: 100, output: 10, cost: paid }) }));
  assert.deepEqual([usage.native.cost, usage.native.equivalentCost], [7, 4]);
  assert.equal(usage.rows.find(({ provider }) => provider === "openai-sub-1").equivalentCost, 1);
  assert.equal(equivalentNote(usage.native), " (COST $3 · PLAN ≈$4)");
  assert.equal(equivalentNote({ cost: 2, equivalentCost: 2 }), " on plan");
  assert.equal(equivalentNote({ cost: 2 }), "");
});

test("a routed reply is priced as the model that answered, or as the requested one where nobody knows that", () => {
  const catalog = catalogOf([
    { provider: "router", id: "auto", cost: SONNET },
    { provider: "router", id: "opus", cost: OPUS },
    {
      provider: "anthropic-sub-1",
      id: "fable",
      cost: FREE,
      compat: {
        allowedFallbackModels: [
          { provider: "anthropic-sub-1", model: "first", cost: { ...OPUS, input: 7 } },
          "claude-opus-5",
        ],
      },
    },
    { provider: "anthropic", id: "claude-opus-5", cost: OPUS },
  ]);
  const input = (provider, model, responseModel) => catalog.rates({ provider, model, responseModel })?.input;
  assert.equal(input("router", "auto", "opus"), 5);
  assert.equal(input("router", "auto", "never-heard-of"), 3);
  assert.equal(input("anthropic-sub-1", "fable", "first"), 7, "a fallback brings its own price");
  assert.equal(input("anthropic-sub-1", "fable", "claude-opus-5"), 5, "or is a model of its maker");
  assert.equal(input("anthropic-sub-1", "fable"), 7, "without an answer the first fallback stands for it");
  assert.equal(input("anthropic-sub-1", "fable", "unlisted"), undefined);
  assert.equal(input("anthropic-sub-2", "claude-opus-5"), 5, "an account channel has its maker's rates");
});

test("Kimi accounts are priced at Kimi Coding's rates, also when they are no longer registered", () => {
  const catalog = catalogOf({ "kimi-coding/k3": SONNET });
  for (const provider of ["kimi-sub-2", "kimi-api-2"])
    assert.equal(catalog.estimate({ provider, model: "k3" })?.output, 15);
});

test("Kimi Coding's free k3.2-flash entry gets the API equivalent of kimi-k3.2-flash", () => {
  const price = { input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 0.3 };
  const catalog = catalogOf({ "kimi-coding/k3.2-flash": FREE, "opencode-go/kimi-k3.2-flash": price });
  for (const provider of ["kimi-coding", "kimi-api-2", "kimi-sub-1"]) {
    const { totals } = chargeFor(tokens({ input: 1e6 }), { provider, model: "k3.2-flash" }, catalog);
    close(totals.equivalentCost, price.input);
  }
});

test("replacing a provider changes its direct price immediately and its indexed aliases within a second", (t) => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const models = [{ provider: "acme", id: "acme-large", cost: SONNET }];
  const catalog = catalogOf(models);
  const exact = () => catalog.rates({ provider: "acme", model: "acme-large" });
  const alias = () => catalog.estimate({ provider: "antigravity", model: "acme-large" });
  assert.deepEqual([exact(), alias()], [SONNET, SONNET]);
  models[0] = { ...models[0], cost: OPUS };
  assert.equal(exact(), OPUS);
  now = 1000;
  assert.equal(alias(), OPUS);
  models[0] = { ...models[0], cost: FREE };
  assert.equal(exact(), undefined, "a free model stops quoting the previous price immediately");
  now = 2000;
  assert.deepEqual([exact(), alias()], [undefined, undefined]);
});

test("models that codemode scripts call are priced too", () => {
  const catalog = catalogOf([], {
    getModelsOfType: (type) =>
      type === "classifier" ? [{ provider: "typesafe", id: "jev-latest", cost: SONNET }] : [],
  });
  assert.equal(catalog.rates({ provider: "typesafe", model: "jev-latest" })?.input, 3);
});

test("a model that has no price is not looked for with every reply, and is priced soon after it is registered", (t) => {
  let now = 0;
  let reads = 0;
  t.mock.method(performance, "now", () => now);
  const models = [{ provider: "anthropic", id: "claude-opus-5", cost: OPUS }];
  const catalog = catalogOf(models, { getAll: () => (reads++, models) });
  const input = () => catalog.rates({ provider: "acme", model: "acme-large" })?.input;
  assert.equal(input(), undefined);
  const first = reads;
  for (let reply = 0; reply < 1000; reply++) input();
  assert.equal(reads, first);
  models.push({ provider: "acme", id: "acme-large", cost: SONNET });
  now = 1000;
  assert.equal(input(), 3);
});

test("a placeholder is not billed: one its producer marked, or an unmarked estimate of Antigravity's from before", () => {
  const estimate = { input: 2000, output: 400, cacheRead: 0, cacheWrite: 0, totalTokens: 60_000, cost: NO_COST };
  const turn = (fields) => ({
    provider: "antigravity",
    api: "agy-bridge",
    stopReason: "toolUse",
    usage: estimate,
    ...fields,
  });
  const marked = (kind, contract = MARKER) => ({ orbitUsage: { contract, kind } });
  assert.equal(isPlaceholder(turn()), true);
  assert.equal(isPlaceholder(turn({ provider: "orbit-agy" })), true);
  assert.equal(isPlaceholder(turn({ stopReason: "stop" })), false);
  assert.equal(isPlaceholder(turn({ usage: { ...estimate, totalTokens: 2400 } })), false, "a real step adds up");
  assert.equal(
    isPlaceholder(turn({ usage: { ...estimate, cost: { ...NO_COST, total: 0.01 } } })),
    false,
    "a billed one",
  );
  assert.equal(isPlaceholder(turn(marked("exact"))), false, "the producer knows better");
  assert.equal(isPlaceholder({ provider: "other", usage: estimate, ...marked("synthetic") }), true);
  assert.equal(isPlaceholder(turn(marked("exact", "unknown.v9"))), true, "an unknown marker says nothing");
  const usage = new SessionUsage(catalogOf(GOOGLE));
  assert.equal(usage.add(replyEntry({ ...turn(), model: "gemini-4-neon" })), undefined);
  assert.deepEqual(usage.native, emptyTotals());
});

test("a reply several models made is priced for each of them, with a row for every one", () => {
  const part = (model, more) => ({ provider: "antigravity", model, ...FREE, reasoning: 0, ...more });
  const planner = part("gemini-4-neon", { role: "planner", input: 1000, output: 100, cacheRead: 3000 });
  const executor = part("claude-opus-5-5", { role: "executor", input: 500, output: 300, cacheWrite: 200 });
  const reply = (cost, parts = [planner, executor]) =>
    replyEntry({
      provider: "antigravity",
      model: "gemini-pro-orchestrator",
      usage: tokens({ input: 1500, output: 400, cacheRead: 3000, cacheWrite: 200, cost }),
      orbitUsage: { contract: MARKER, kind: "exact", parts },
    });
  const rowsOf = (...entries) => {
    const usage = new SessionUsage(catalogOf(GOOGLE));
    for (const item of entries) usage.add(item);
    return { usage, cost: Object.fromEntries(usage.rows.map(({ model, costUsd }) => [model, costUsd])) };
  };
  const planned = (1000 * 3 + 100 * 15 + 3000 * 0.15) / 1e6;
  const executed = (500 * 5 + 300 * 25 + 200 * 6.25) / 1e6;

  const estimated = rowsOf(reply(NO_COST));
  close(estimated.usage.native.cost, planned + executed);
  assert.equal(estimated.usage.native.input, 1500, "its tokens count once");
  close(estimated.cost["gemini-4-neon"], planned);
  close(estimated.cost["claude-opus-5-5"], executed);

  const billed = rowsOf(reply({ ...NO_COST, total: 0.5 }));
  close(billed.usage.native.cost, 0.5, "a reported cost stays");
  close(billed.cost["gemini-4-neon"], (0.5 * planned) / (planned + executed), "and is divided as the prices are");

  const wrong = rowsOf(reply(NO_COST, [planner]));
  assert.deepEqual(Object.keys(wrong.cost), ["gemini-pro-orchestrator"], "parts that do not add up are ignored");

  const priced = partCost({ ...planner, costUsd: 2 * planned }, catalogOf(GOOGLE));
  close(priced.total, 2 * planned, "a part's own price");
  close(priced.cacheRead, (2 * 3000 * 0.15) / 1e6, "is spread as its model's rates are");

  const local = { ...reply(NO_COST), message: { ...reply(NO_COST).message, provider: "ollama" } };
  assert.equal(rowsOf(local).usage.native.cost, 0, "a local reply stays free, whatever it declares");
});

test("a summary is billed to the model of its own branch, and an extension's to the one it names", () => {
  const usage = new SessionUsage(
    catalogOf({
      "google/gemini-4-neon": NEON,
      "anthropic/sonnet": SONNET,
      "google/flash-lite": { ...FREE, input: 0.1 },
    }),
  );
  const work = tokens({ input: 1e6 });
  const root = entry({ type: "model_change", provider: "local", modelId: "qwen-free" });
  const plan = entry({ type: "model_change", parentId: root.id, provider: "antigravity", modelId: "gemini-4-neon" });
  const cost = (fields) => usage.add(entry({ usage: work, ...fields }))?.totals.cost;
  usage.add(root);
  usage.add(plan);
  assert.equal(cost({ type: "compaction", parentId: root.id }), 0, "the other branch still has its local model");
  assert.equal(cost({ type: "compaction", parentId: plan.id }), 3);
  assert.equal(cost({ type: "compaction", parentId: plan.id, fromHook: true }), 0, "nobody knows an extension's model");
  const named = { provider: "google-ai-ultra", model: "flash-lite" };
  close(cost({ type: "branch_summary", parentId: plan.id, fromHook: true, details: named }), 0.1);
});

test("a tool's usage is priced only for a model its details name, never for the session's", () => {
  const usage = new SessionUsage(catalogOf({ "google/gemini-4-neon": NEON }));
  const reply = replyEntry({ provider: "google-ai-ultra", model: "gemini-4-neon", usage: tokens() });
  usage.add(reply);
  const cost = (details) => {
    const message = {
      role: "toolResult",
      toolCallId: "c",
      toolName: "t",
      content: [],
      details,
      usage: tokens({ input: 1e6 }),
    };
    return usage.add(entry({ type: "message", parentId: reply.id, message })).totals.cost;
  };
  assert.equal(cost({ calls: [{ name: "models.classify", args: "local/tiny" }] }), 0);
  assert.equal(cost({ provider: "google-ai-ultra", model: "gemini-4-neon" }), 3);
});

test("every entry counts once, Pi's own requests also apart, and the rows of the models add up", () => {
  const usage = new SessionUsage(catalogOf({ "p/m": SONNET }));
  const spent = tokens({ input: 200, output: 100, cacheRead: 300, cacheWrite: 20, cost: { ...NO_COST, total: 0.03 } });
  const model = { provider: "p", model: "m" };
  const own = [
    replyEntry({ ...model, usage: spent }),
    entry({ type: "usage", kind: "cache_warm", ...model, usage: spent }),
    entry({ type: "compaction", usage: spent }),
    entry({ type: "branch_summary", usage: spent }),
  ];
  const others = [
    entry({ type: "message", message: { role: "toolResult", usage: spent } }),
    entry({ type: "usage", kind: "subagent", ...model, usage: spent }),
  ];
  const nothing = [
    entry({ type: "custom", customType: "orbit.pi-metrics.v2", data: { usage: spent } }),
    entry({ type: "message", message: { role: "user", content: "hi" } }),
  ];
  for (const item of [...own, ...others, ...nothing]) usage.add(item);
  assert.deepEqual([usage.native.input, usage.native.output, usage.native.cacheWrite], [1200, 600, 120]);
  assert.equal(usage.main.input, 800);
  close(usage.native.cost, 0.18);
  close(
    usage.rows.reduce((sum, { costUsd }) => sum + costUsd, 0),
    0.18,
    "the rows",
  );
  assert.ok(
    usage.rows.some(({ provider }) => provider === "other"),
    "usage that names no model has a row too",
  );
});

test("numbers are all that is kept of a usage record", () => {
  const dirty = {
    ...tokens({ input: 5 }),
    output: Infinity,
    cacheRead: -1,
    reasoning: 2,
    secret: "no",
    cost: { total: 1, note: "no" },
  };
  assert.deepEqual(cleanUsage(dirty), { ...tokens({ input: 5 }), cost: { ...NO_COST, total: 1 }, reasoning: 2 });
});
