import assert from "node:assert/strict";
import test from "node:test";
import { MODEL, openEngine } from "../support/engine.mjs";
import { close, FREE, SONNET } from "../support/pricing.mjs";

test("the model in use is described with its limits, levels, prices and the settings that shape its requests", (t) => {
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
  const { provider, id, thinkingLevel, thinkingBudget, thinkingLevels, inputModalities, inputLimits } = shown;
  assert.deepEqual([provider, id, thinkingLevel, thinkingBudget], ["anthropic", "claude-sonnet-4-5", "high", 16_000]);
  assert.deepEqual(thinkingLevels, ["off", "low", "medium", "high", "max"]);
  assert.deepEqual(inputModalities, ["text", "image"]);
  assert.deepEqual(inputLimits, { maxRequestBytes: 33_554_432, imagesPerMessage: 20, imagesPerRequest: null });
  assert.deepEqual(shown.promptCache, { shortTtlMs: 300_000, longTtlMs: 3_600_000 }, "Pi has them in seconds");
  assert.deepEqual([shown.reserveTokens, settings.codemodeMode, settings.cacheWarming], [16_384, "hybrid", "on"]);
  assert.deepEqual([rates.input, rates.activeTierAbove, rates.tiers[0].active], [3, null, false]);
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
  assert.deepEqual([model.isSubscription, model.costSource, model.rates.input], [true, "fallback", 3]);
  for (const key of ["cost", "equivalentCost"]) close(telemetry.nativeTotals[key], 0.759, key);
  const { cacheTtlMs, misses } = telemetry.cacheHealth;
  assert.deepEqual([cacheTtlMs, misses.idle_ttl, misses.partial], [300_000, 0, 1], "two seconds are not five minutes");
});

test("without a model there is nothing to describe, and nothing fails", (t) => {
  const { model } = openEngine(t, { context: { model: undefined } }).view;
  const { provider, contextWindow, rates, thinkingLevels, inputLimits, isSubscription } = model;
  assert.deepEqual(
    [provider, contextWindow, rates, thinkingLevels, inputLimits, isSubscription],
    [null, null, null, null, null, false],
  );
});
