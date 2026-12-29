import assert from "node:assert/strict";
import test from "node:test";
import { RequestLedger } from "../../src/requests/request-ledger.ts";
import { recordOf } from "../support/requests.mjs";

const request = (id, ttftMs, message) =>
  recordOf([[ttftMs, "text_delta", "a"], [ttftMs + 500, "text_delta", "more-text"], [ttftMs + 1000]], {
    id,
    reasoning: null,
    ...message,
  });
const run = (fields) => ({
  run: "run",
  state: "settled",
  ttftMs: 300,
  effectiveTps: 50,
  toolMs: 400,
  ...fields,
});

test("the branch tells how long its requests took, those with a cached prompt apart, and where the time went", () => {
  const ledger = new RequestLedger();
  for (let n = 1; n <= 20; n++) ledger.add(request(`r${n}`, 100 * n));
  ledger.add(request("cold", 5000, { usage: { input: 9, output: 100, cacheRead: 0, cacheWrite: 0 } }));
  ledger.addRun(run());
  ledger.addCompaction(2000);
  ledger.addCompaction(-5);
  const latency = ledger.latency(undefined, undefined);
  const { minTtftMs, p50TtftMs, p95TtftMs, maxTtftMs, cachedAvgTtftMs, uncachedAvgTtftMs } = latency;
  assert.deepEqual(
    [minTtftMs, p50TtftMs, p95TtftMs, maxTtftMs, cachedAvgTtftMs, uncachedAvgTtftMs],
    [100, 1100, 2000, 5000, 1050, 5000],
  );
  assert.deepEqual(
    [latency.coveredRequests, latency.totalRequests, latency.latestTtftMs, latency.tpotMs],
    [21, 21, 5000, 10],
  );
  assert.deepEqual(latency.wallSplit, { ttftMs: 26_000, streamMs: 21_000, compactionMs: 2000, toolMs: 400 });
});

test("the rate of an activity is its own, or nobody's until its first request ended", () => {
  const ledger = new RequestLedger();
  ledger.add(request("a", 100));
  assert.equal(ledger.live(undefined, undefined).effTps, 100, "that of the branch, without an activity");
  ledger.addRun(run());
  const measured = { ttftMs: 700, liveTps: 33 };
  const started = run({ state: "running", effectiveTps: null, ttftMs: null, toolMs: 70 });
  assert.equal(ledger.live({ ttftMs: null, responseMs: 1234 }, started).waitingMs, 1234);
  assert.deepEqual(ledger.live(measured, started), {
    waitingMs: null,
    activeTtftMs: 700,
    liveObsTps: 33,
    effTps: null,
  });
  assert.deepEqual(ledger.live(undefined, { ...started, ttftMs: 250, effectiveTps: 44 }), {
    waitingMs: null,
    activeTtftMs: null,
    liveObsTps: null,
    effTps: 44,
  });
  assert.equal(ledger.latency(measured, started).wallSplit.toolMs, 470, "its tools take time already");
  assert.deepEqual(ledger.live(undefined, undefined), {
    waitingMs: null,
    activeTtftMs: null,
    liveObsTps: null,
    effTps: 50,
  });
});

test("an empty branch has no figures", () => {
  const { totalRequests, meanTtftMs, p95TtftMs, minTtftMs, effTps, tpotMs } = new RequestLedger().latency();
  assert.deepEqual(
    [totalRequests, meanTtftMs, p95TtftMs, minTtftMs, effTps, tpotMs],
    [0, null, null, null, null, null],
  );
});
