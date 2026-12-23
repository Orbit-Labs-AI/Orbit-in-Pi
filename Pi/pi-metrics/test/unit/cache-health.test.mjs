import assert from "node:assert/strict";
import test from "node:test";
import { CacheHealth } from "../../src/usage/cache-health.ts";
import { priceTokens } from "../../src/usage/catalog.ts";
import { close, SONNET, tokens } from "../support/pricing.mjs";

const MINUTE = 60_000;

/** Sends prompts of one session: `[input, cacheRead, cacheWrite]` at a time, to a model. */
function session({ rates = SONNET } = {}) {
  const health = new CacheHealth();
  const send = ([input, cacheRead = 0, cacheWrite = 0, more = {}], at = 0, model = "anthropic/sonnet") => {
    const usage = tokens({ input, cacheRead, cacheWrite, ...more });
    return health.observe({ model, at, tokens: usage, cost: priceTokens(usage, SONNET), rates, ttlMs: 5 * MINUTE });
  };
  return { health, send };
}

test("a prompt that found its prefix is a hit, and one that did not tells why", () => {
  const { health, send } = session();
  assert.equal(send([20_000]).status, "fresh", "the first has nothing to compare with");
  assert.equal(send([2500, 19_500], 1000).status, "cached", "500 missed tokens are the rounding of cache blocks");
  const evicted = send([22_000], 2000);
  assert.deepEqual([evicted.status, evicted.missedTokens], ["eviction", 22_000]);
  close(evicted.missedCost, (22_000 * (3 - 0.3)) / 1e6, "what reading them anew cost");
  assert.equal(send([12_000, 10_000], 3000).status, "partial");
  assert.equal(send([22_000], 3000 + 6 * MINUTE).status, "idle_ttl");
  assert.equal(send([22_000], 3000 + 7 * MINUTE, "anthropic/opus").status, "model_switch");
  assert.deepEqual(health.misses, { eviction: 1, partial: 1, idle_ttl: 1, model_switch: 1 });
  assert.deepEqual([health.compared, health.hits, health.latestHit], [5, 1, 0]);
  assert.equal(health.wasteTokens, 22_000 + 12_000 + 22_000 + 22_000);
});

test("after a summary the next prompt has no prefix to miss, and a request that kept the cache warm is one", () => {
  const { health, send } = session();
  send([22_000]);
  health.forget();
  assert.equal(send([8000], MINUTE).status, "fresh");
  health.warm("anthropic/sonnet", tokens({ input: 1, cacheRead: 8000 }), 4 * MINUTE);
  assert.equal(send([100, 8000], 8 * MINUTE).status, "cached", "within the lifetime since it was warmed");
});

test("a provider that reports no cache cannot miss it", () => {
  const { health, send } = session();
  for (let turn = 0; turn < 3; turn++) assert.equal(send([20_000], turn).missedTokens, 0);
  assert.equal(health.compared, 0);
});

test("a prompt nobody counted changes nothing", () => {
  const { health, send } = session();
  send([1000, 9000]);
  assert.equal(send([0]).status, "unknown");
  assert.equal(health.latestHit, 90);
});

test("what the cache saved leaves out what writing to it cost more", () => {
  const { health, send } = session();
  send([20_000]);
  send([500, 19_500, 2000], 1000);
  close(health.savings, (19_500 * 2.7 - 2000 * 0.75) / 1e6);
  close(health.cumulativeHit, (19_500 / 42_000) * 100);
  close(health.prefixHit, 97.5);
});

test("a write for an hour that is read once has not paid off", () => {
  const { health, send } = session();
  send([0, 0, 100_000, { cacheWrite1h: 100_000 }]);
  send([0, 100_000], 1000);
  close(health.withoutCache, 0.6);
  close(health.savings, -0.03);
});

test("without rates the price of plain input is what the prompt itself paid", () => {
  const { health, send } = session({ rates: undefined });
  send([1000, 9000]);
  close(health.savings, (9000 * 2.7) / 1e6);
});
