import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { clampThinkingLevel, getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import { readJson, setEnv, tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { ModelCatalog } from "../../src/models/catalog.ts";
import { toAgyEffort } from "../../src/models/efforts.ts";
import { entriesFromRaw, FALLBACK_MODELS_RAW } from "../../src/models/listing.ts";
import { orchestratorChoices } from "../../src/models/orchestrator.ts";
import { canonicalResponseModelSlug, computeUsageCost, resolveModelMetadata } from "../../src/models/pricing.ts";
import { toProviderModels } from "../../src/models/provider-models.ts";

const CHRISTMAS = Date.UTC(2026, 11, 24);
const listed = (raw = FALLBACK_MODELS_RAW, nowMs = CHRISTMAS) =>
  new Map(entriesFromRaw(raw, { nowMs }).map((entry) => [entry.id, entry]));
const prices = ({ pricing }) => [pricing.input, pricing.output, pricing.cacheRead, pricing.cacheWrite];
const isClose = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

test("models that differ only in their effort are one model of Pi, with AGY's name, limits and price", () => {
  const models = listed();
  assert.deepEqual(
    [...models.values()].map((entry) => [entry.id, entry.displayName, entry.efforts?.join(" "), ...prices(entry)]),
    [
      ["gemini-4-neon", "Gemini Neon", "low medium high xhigh", 3, 15, 0.15, 0],
      ["gemini-4-carbon", "Gemini Carbon", "low medium high", 4, 20, 0.2, 0],
      ["gemini-helium", "Gemini Helium", "low medium high xhigh", 1.5, 7.5, 0.075, 0],
      ["gemini-4-hydrogen", "Gemini Hydrogen", "low medium high xhigh", 1.5, 7.5, 0.075, 0],
      ["gemini-pro-orchestrator-neon", "Orchestrator (Neon)", undefined, 3, 15, 0.15, 0],
      ["gemini-pro-orchestrator", "Orchestrator (Carbon)", undefined, 4, 20, 0.2, 0],
      ["claude-opus-5-5", "Claude Opus 5.5", "low medium high", 4, 20, 0.2, 5],
      ["claude-sonnet-5-5", "Claude Sonnet 5.5", "low medium high", 2, 10, 0.1, 2.5],
    ],
  );
  const limits = (id) => [
    models.get(id).contextWindow,
    models.get(id).maxTokens,
    models.get(id).inputLimits.maxRequestBytes,
  ];
  assert.deepEqual(limits("gemini-4-neon"), [1_048_576, 65_536, 104_857_600]);
  assert.deepEqual(limits("claude-opus-5-5"), [1_000_000, 128_000, 33_554_432]);
});

test("Pi offers exactly the thinking levels AGY has, and an account's models under its name and rank", () => {
  const models = new Map(toProviderModels([...listed().values()], { rank: 0 }).map((model) => [model.id, model]));
  const levels = (id) => getSupportedThinkingLevels(models.get(id));
  assert.deepEqual(levels("gemini-4-neon"), ["low", "medium", "high", "xhigh"]);
  assert.deepEqual(levels("gemini-4-carbon"), ["low", "medium", "high"]);
  assert.deepEqual(levels("gemini-pro-orchestrator-neon"), ["off"]);
  assert.equal(clampThinkingLevel(models.get("gemini-4-neon"), "max"), "xhigh", "no level is invented");
  const place = (account) =>
    toProviderModels([...listed().values()], account)
      .filter(({ id }) => ["gemini-4-neon", "gemini-pro-orchestrator"].includes(id))
      .map(({ label, rank }) => [label, rank]);
  assert.deepEqual(place({ rank: 0 }), [
    [undefined, undefined],
    ["orchestrator", 1],
  ]);
  assert.deepEqual(place({ rank: 2, name: "Work" }), [
    ["Work", 2],
    ["orchestrator · Work", 3],
  ]);
});

test("a thinking level AGY does not have becomes the closest lower one", () => {
  const tiers = ["low", "medium", "high"];
  assert.deepEqual(
    ["minimal", "low", "medium", "high", "xhigh", "max"].map((level) => toAgyEffort(level, tiers)),
    ["low", "low", "medium", "high", "high", "high"],
  );
  assert.equal(toAgyEffort("max", [...tiers, "xhigh", "max"]), "max");
});

test("lines of agy models that are none are left out", () => {
  const models = listed(
    "Loading…\ngemini-4-neon-high\tGemini Neon (High)\ngpt-oss-120b\tGPT OSS\nerror: x\n\nodd-model\tOdd\n",
  );
  assert.deepEqual([...models.keys()], ["gemini-4-neon-high", "odd-model"]);
});

for (const [provider, id] of [
  ["google", "gemini-3.5-flash"],
  ["google", "gemini-2.5-flash"],
  ["anthropic", "claude-opus-5-6"],
  ["anthropic", "claude-sonnet-5-6"],
])
  test(`AGY uses Pi's exact ${id} chat price before a family guess or an old table`, (t) => {
    const storePath = join(tempDir(t), "models-store.json");
    const builtin = getBuiltinModels(provider).find((model) => model.id === id);
    const agy = resolveModelMetadata(`${provider}/${id}-high`, { storePath, modelEnum: 1535 });
    assert.deepEqual(agy.pricing, builtin.cost);
    assert.equal(agy.compactionLimit, provider === "google" ? 512_000 : 840_000);
    assert.equal(computeUsageCost(id, { input: 0, output: 1_000_000 }).total, builtin.cost.output);
  });

test("a long input pays the rate of the matching Pi price tier, including the cache surcharge", () => {
  const pricing = {
    input: 1,
    output: 2,
    cacheRead: 0,
    cacheWrite: 1,
    tiers: [{ inputTokensAbove: 100, input: 2, output: 5, cacheRead: 1, cacheWrite: 3 }],
  };
  const bill = (input) =>
    computeUsageCost("claude-example", { input, output: 1, cacheRead: 50, inferredCacheWrite: 5 }, { pricing });
  isClose(bill(50).total, 52 / 1_000_000);
  isClose(bill(51).total, 162 / 1_000_000);
});

test("a price that changes on a day applies from that day on", () => {
  const carbon = (nowMs) => prices(resolveModelMetadata("gemini-4-carbon", { nowMs }));
  assert.deepEqual(carbon(Date.UTC(2026, 10, 30)), [2, 10, 0.1, 0]);
  assert.deepEqual(carbon(Date.UTC(2026, 11, 1)), [4, 20, 0.2, 0]);
  const paid = Date.UTC(2027, 0, 12);
  for (const [slug, input] of [
    ["gemini-4-neon", 3],
    ["gemini-4-carbon", 4],
    ["gemini-4-hydrogen", 1.5],
    ["gemini-helium", 1.5],
  ]) {
    assert.equal(resolveModelMetadata(slug, { nowMs: paid - 1 }).pricing.cacheWrite, 0, slug);
    assert.equal(resolveModelMetadata(slug, { nowMs: paid }).pricing.cacheWrite, input * 1.25, slug);
  }
  assert.equal(resolveModelMetadata("gemini-3.8-flash", { nowMs: paid }).pricing.cacheWrite, 0);
});

test("the names AGY's backend reports lead to the model Pi lists, the label before the number", () => {
  const names = [
    ["gemini-4-neon-xhigh", {}, "gemini-4-neon"],
    ["gemini-4-helium", { modelEnum: 1558 }, "gemini-helium"],
    ["gemini-4-hydrogen-tiered", {}, "gemini-4-hydrogen"],
    ["gemini-pro-orchestrator-neon", {}, "gemini-pro-orchestrator-neon"],
    [
      "gemini-flash-worker-agy",
      { modelEnum: 1669, modelLabel: "Gemini 4 Hydrogen (Orchestrator)" },
      "gemini-4-hydrogen",
    ],
    ["gemini-flash-worker-agy", {}, "gemini-3.8-flash"],
    ["m535", {}, "gemini-4-neon"],
    ["", { modelEnum: 1402 }, "claude-opus-5-5"],
    ["models/gemini-4-carbon-low", {}, "gemini-4-carbon"],
  ];
  for (const [slug, named, expected] of names) assert.equal(canonicalResponseModelSlug(slug, named), expected, slug);
});

test("a cost adds up its parts, and cached tokens written to Claude's cache cost only the surcharge", () => {
  const pricing = { pricing: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 } };
  const inferred = computeUsageCost(
    "x",
    { input: 200_000, output: 10_000, cacheRead: 100_000, inferredCacheWrite: 100_000 },
    pricing,
  );
  isClose(inferred.total, 0.8 + 0.2 + 0.02 + 0.1);
  const known = computeUsageCost(
    "x",
    { input: 0, output: 0, cacheWrite: 100_000, inferredCacheWrite: 100_000 },
    pricing,
  );
  isClose(known.total, 0.5);
});

test("a refreshed chat price from the right provider includes its long-context tier", (t) => {
  const storePath = join(tempDir(t), "models-store.json");
  const id = "claude-future";
  const rate = { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 };
  const cost = { ...rate, tiers: [{ ...rate, inputTokensAbove: 100, output: 5 }] };
  const save = (cost) => writeFileSync(storePath, JSON.stringify({ anthropic: { models: [{ id, cost }] } }));
  save(rate);
  const price = () => resolveModelMetadata(id, { storePath }).pricing;
  assert.deepEqual(price(), rate);
  save(cost);
  assert.deepEqual(price(), cost);
});

test("a model this package does not know gets price and window from Pi's own list, however long that is", (t) => {
  const storePath = join(tempDir(t), "models-store.json");
  const filler = Array.from({ length: 4000 }, (_, i) => ({ id: `m-${i}`, name: "x".repeat(80) }));
  const model = { id: "gemini-9-xenon", cost: { input: 10, output: 50 }, contextWindow: 2_000_000, maxTokens: 9000 };
  const decoy = { ...model, cost: { input: 1, output: 1 } };
  writeFileSync(
    storePath,
    JSON.stringify({
      proxy: { models: [decoy] },
      anthropic: { models: [decoy] },
      google: {
        models: [...filler, { ...model, type: "chat" }, { ...decoy, type: "image" }, { ...decoy, type: "classifier" }],
      },
    }),
  );
  const known = resolveModelMetadata("gemini-9-xenon-high", { storePath });
  assert.deepEqual([...prices(known), known.contextWindow, known.maxTokens], [10, 50, 0, 0, 2_000_000, 9000]);
  assert.deepEqual(prices(resolveModelMetadata("claude-next", { storePath })), [3, 15, 0.15, 0], "else a middle one");
});

test("an Orchestrator's roles offer the models that suit them best first, and its presets by name", () => {
  const { models, presets } = orchestratorChoices([...listed().values()]);
  assert.deepEqual([models.planner[0], models.executor[0]], ["gemini-4-neon", "gemini-helium"]);
  assert.deepEqual(
    [...presets],
    [
      ["neon", "gemini-pro-orchestrator-neon"],
      ["carbon", "gemini-pro-orchestrator"],
    ],
  );
});

const HOUR = 3_600_000;
const WITH_XENON = `${FALLBACK_MODELS_RAW}\ngemini-9-xenon\tGemini Xenon`;

/** A catalog with an agy of its own; `answers` are what `agy models` prints, one after another. */
function catalog(t, { answers = [FALLBACK_MODELS_RAW], cached, ready } = {}) {
  setEnv(t, { PI_OFFLINE: undefined });
  const [cacheFile, runs] = [join(tempDir(t), "models-cache.json"), []];
  const cli = {
    fingerprint: "agy-1",
    run: async (args, options) => {
      runs.push({ args, env: options.env });
      await ready;
      const next = answers.length > 1 ? answers.shift() : answers[0];
      return next === undefined
        ? { code: 1, stdout: "", truncated: false }
        : { code: 0, stdout: next, truncated: false };
    },
  };
  const clock = { now: CHRISTMAS };
  if (cached) writeFileSync(cacheFile, JSON.stringify({ agy: "agy-1", savedAt: clock.now, ...cached }));
  const make = (options) => new ModelCatalog({ cli, cacheFile, now: () => clock.now, nowMs: CHRISTMAS, ...options });
  return { make, cli, clock, runs, answers, saved: () => readJson(cacheFile) };
}
const has = (list, id) => list.entries.some((entry) => entry.id === id);

test("the first start offers the models of this release at once, and lists them in the background", async (t) => {
  const agy = Promise.withResolvers();
  const { make, runs, saved } = catalog(t, { answers: [WITH_XENON], ready: agy.promise });
  const list = make();
  let refreshes = 0;
  list.onRefresh(() => refreshes++);
  await list.start();
  assert.ok(has(list, "gemini-4-neon") && !has(list, "gemini-9-xenon"));
  const asked = Promise.all([list.refresh({ force: true }), list.refresh({ force: true })]);
  agy.resolve();
  await asked;
  assert.ok(has(list, "gemini-9-xenon"));
  assert.deepEqual([runs.length, refreshes], [1, 1], "whoever wants the list, agy is asked once");
  assert.equal(saved().raw, WITH_XENON);
  await list.refresh({ force: true });
  assert.equal(runs.length, 1, "nor again right after the answer");
});

test("the list of an installed release serves for six hours, that of another is replaced", async (t) => {
  const { make, cli, clock, runs, saved } = catalog(t, { cached: { raw: FALLBACK_MODELS_RAW } });
  await make().start();
  assert.equal(runs.length, 0);
  cli.fingerprint = "agy-2";
  await make().start();
  await until(() => saved().agy === "agy-2", "the new list");
  clock.now += 7 * HOUR;
  await make().start();
  assert.equal(runs.length, 2);
});

test("a listing cut short neither hides a model nor replaces a whole one", async (t) => {
  const cut = "gemini-4-hydrogen-high\tGemini Hydrogen (High)\ngemini-4-hydrogen-low\tGemini Hydrogen (Low)";
  const { make, clock, saved } = catalog(t, { answers: [cut], cached: { raw: WITH_XENON } });
  clock.now += 7 * HOUR;
  const list = make();
  await list.start();
  await list.refresh({ force: true });
  assert.ok(has(list, "gemini-4-hydrogen") && has(list, "gemini-4-carbon"));
  assert.equal(saved().raw, WITH_XENON);
});

test("agy is not asked while Pi is offline, when Pi forbids the network, or once the request is given up", async (t) => {
  const { make, runs } = catalog(t);
  const list = make();
  await list.refresh({ force: true, allowNetwork: false });
  await list.refresh({ allowNetwork: false });
  await list.refresh({ force: true, signal: AbortSignal.abort() });
  setEnv(t, { PI_OFFLINE: "1" });
  await list.start();
  await list.refresh();
  await list.refresh({ force: true });
  assert.deepEqual(runs, []);
  assert.ok(has(list, "gemini-4-neon"));
});

test("a run that ends before a background refresh waits for another release's list, once an hour when it gets none", async (t) => {
  const { make, clock, runs, answers, saved } = catalog(t, {
    answers: [undefined],
    cached: { raw: FALLBACK_MODELS_RAW, agy: "agy-0" },
  });
  const start = async () => {
    const list = make();
    await list.start({ shortRun: true });
    return list;
  };
  assert.ok(has(await start(), "gemini-4-neon"), "without an answer the earlier list serves");
  assert.equal(saved().raw, FALLBACK_MODELS_RAW);
  await start();
  assert.equal(runs.length, 1, "within the hour nobody waits again");
  clock.now += 2 * HOUR;
  answers.splice(0, 1, WITH_XENON);
  assert.ok(has(await start(), "gemini-9-xenon"));
  assert.equal(saved().agy, "agy-1");
});

test("the models are listed with the sign-in of an account of Pi's", async (t) => {
  const { make, runs } = catalog(t);
  const list = make({ environment: () => ({ HOME: "/homes/antigravity-2" }) });
  await list.refresh({ force: true });
  assert.deepEqual(runs, [{ args: ["models"], env: { HOME: "/homes/antigravity-2" } }]);
});

test("a listener of a session Pi has replaced cannot break the refresh", async (t) => {
  const { make } = catalog(t, { answers: [WITH_XENON] });
  const list = make();
  list.onRefresh(() => {
    throw new Error("This extension ctx is stale");
  });
  await list.refresh({ force: true });
  assert.ok(has(list, "gemini-9-xenon"));
});
