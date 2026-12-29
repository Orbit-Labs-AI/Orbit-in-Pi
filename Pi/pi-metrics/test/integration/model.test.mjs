import assert from "node:assert/strict";
import test from "node:test";
import { MODEL, openEngine } from "../support/engine.mjs";
import { close, FREE, SONNET } from "../support/pricing.mjs";

test("the model in use is described with its limits, effort, prices and the settings that shape its requests", (t) => {
  const tier = { ...SONNET, input: 6, inputTokensAbove: 200_000 };
  const model = {
    ...MODEL,
    contextWindow: 1_000_000,
    cost: { ...SONNET, tiers: [tier] },
    reasoning: true,
    thinkingLevelMap: { minimal: null, max: "max" },
    input: ["text", "image"],
    inputLimits: { maxRequestBytes: 33_554_432, images: { maxPerMessage: 20, maxPerRequest: 0 } },
  };
  const s = openEngine(t, {
    model,
    settings: {
      codemode: { mode: "hybrid" },
      cacheWarming: "on",
      compaction: { enabled: true, reserveTokens: 16_384 },
      thinkingBudgets: { high: 16_000 },
    },
  });
  const { rates, settings, ...shown } = s.view.model;
  const { provider, id, thinkingLevel, inputModalities, inputLimits } = shown;
  assert.deepEqual([provider, id, thinkingLevel], ["anthropic", "claude-sonnet-4-5", "high"]);
  assert.equal("thinkingBudget" in shown, false, "a configured budget is not a cap on adaptive reasoning");
  assert.deepEqual(inputModalities, ["text", "image"]);
  assert.deepEqual(inputLimits, { maxRequestBytes: 33_554_432, imagesPerMessage: 20, imagesPerRequest: null });
  assert.deepEqual(shown.promptCache, { shortTtlMs: 300_000, longTtlMs: 3_600_000 }, "Pi has them in seconds");
  assert.deepEqual([shown.reserveTokens, settings.codemodeMode, settings.cacheWarming], [16_384, "hybrid", "on"]);
  assert.deepEqual([rates.input, rates.activeTierAbove], [3, null]);
  s.engine.observeContext(200_001);
  const above = s.view.model.rates;
  assert.deepEqual([above.input, above.activeTierAbove, above.cacheWrite1h], [6, 200_000, 12]);
});

test("a plan's model is shown as one, at its maker's prices, and its cache lives as long as Pi says", (t) => {
  const plan = { ...MODEL, provider: "fixture-plan", id: "orchard", cost: FREE };
  const s = openEngine(t, {
    model: plan,
    models: [plan, { ...plan, provider: "google", cost: { input: 3, output: 15, cacheRead: 0.15, cacheWrite: 0 } }],
    registry: { isUsingOAuth: () => true, getProvider: () => ({ auth: { oauth: { isSubscription: true } } }) },
  });
  s.reply("one", { input: 100_000, output: 10_000 }, { timestamp: 5500 });
  s.reply("two", { input: 50_000, output: 10_000, cacheRead: 60_000 }, { timestamp: 7500 });
  const { model, telemetry } = s.view;
  assert.deepEqual([model.billing, model.costSource, model.rates.input], ["plan", "fallback", 3]);
  for (const key of ["cost", "equivalentCost"]) close(telemetry.nativeTotals[key], 0.759, key);
  const { misses } = telemetry.cacheHealth;
  assert.deepEqual([misses.idle_ttl, misses.partial], [0, 1], "two seconds are not five minutes");
});

test("the dashboard follows a replacement price even if Pi still holds the selected model object", (t) => {
  const models = [MODEL];
  const s = openEngine(t, { models });
  assert.equal(s.view.model.rates.input, 3);
  models[0] = { ...MODEL, cost: { ...SONNET, input: 7 } };
  assert.equal(s.view.model.rates.input, 7);
  models[0] = { ...MODEL, cost: FREE };
  assert.equal(s.view.model.rates, null);
});

test("without a model there is nothing to describe, and nothing fails", (t) => {
  const { model } = openEngine(t, { context: { model: undefined } }).view;
  const { provider, contextWindow, rates, inputLimits, billing } = model;
  assert.deepEqual([provider, contextWindow, rates, inputLimits, billing], [null, null, null, null, null]);
});

test("a Radius charge follows the answering model across errors, not across a different successful answer", (t) => {
  const model = { ...MODEL, api: "pi-messages", provider: "radius" };
  const { engine, ctx, feed, dashboard } = openEngine(t, { model });
  const shown = dashboard();
  const answer = (status, kind) => {
    engine.providerAnswered(status, { "x-radius-credit-pool": kind }, ctx);
    return feed.getSnapshot().model.billing;
  };
  assert.equal(answer(200, "plan"), "plan");
  assert.equal(answer(429, "payg"), "plan");
  assert.equal(answer(200, "payg"), "payg");
  ctx.model = { ...model, id: "another" };
  assert.equal(engine.billing, null);
  ctx.model = { ...model, provider: "different" };
  assert.equal(engine.billing, null);
  assert.equal(answer(200, "payg"), "payg");
  assert.equal(shown.deltas.at(-1).model.provider, "different");
  assert.equal(answer(200, "unexpected"), null);
  ctx.model = { ...model, api: "openai-completions" };
  assert.equal(answer(200, "plan"), null);
  ctx.model = model;
  assert.equal(engine.billing, null);
});
