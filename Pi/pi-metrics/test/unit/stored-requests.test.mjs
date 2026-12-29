import assert from "node:assert/strict";
import test from "node:test";
import { ENTRY } from "../../src/contract/entries.ts";
import { RequestLedger } from "../../src/requests/request-ledger.ts";
import { StoredRequests } from "../../src/requests/stored-requests.ts";
import { replyEntry, tokens } from "../support/pricing.mjs";

const custom = (customType, data) => ({ type: "custom", customType, data });
const timing = (reply, fields) => ({ reply, run: "r", ttftMs: 800, streamMs: 1100, decoded: [100, 1000], ...fields });
const legacy = {
  schemaVersion: 2,
  messageEntryId: "a",
  runId: "r",
  ttftMs: 1000,
  streamMs: 2000,
  usage: tokens({ output: 100, reasoning: 40 }),
  stopReason: "stop",
  outputTps: 999,
};
const summary = { run: "r", ttftMs: 600, toolMs: 700, aborted: false };

function read(replies, ...entries) {
  const before = JSON.stringify(entries);
  const stored = new StoredRequests();
  for (const id of replies)
    stored.read(replyEntry({ provider: "test", model: "model", usage: tokens({ output: 200 }) }, { id }));
  for (const entry of entries) stored.read(entry);
  const ledger = new RequestLedger();
  ledger.restore(stored);
  assert.equal(JSON.stringify(entries), before);
  return ledger;
}

test("a branch has the last record of each reply, and none of another branch", () => {
  const ledger = read(
    ["a"],
    custom(ENTRY.request, timing("a")),
    custom(ENTRY.request, timing("a", { decoded: [50, 1000] })),
    custom(ENTRY.request, timing("b")),
  );
  assert.deepEqual(
    [ledger.count, ledger.latest.provider, ledger.latest.model, ledger.covered.rate],
    [1, "test", "model", 50],
  );
});

test("the reply supplies the usage and sets an upper bound on measured tokens", () => {
  for (const bad of [null, {}, [], timing("a", { ttftMs: NaN }), timing("a", { run: {} })])
    assert.equal(read(["a"], custom(ENTRY.request, bad)).count, 0);
  for (const decoded of [[], [500, 1000], [100, 1101], [100, 499], [1, Infinity], [NaN, 900], [-1, 600], [1, 1e-300]]) {
    const ledger = read(["a"], custom(ENTRY.request, timing("a", { decoded })));
    assert.deepEqual([ledger.count, ledger.covered.rate], [1, null]);
  }
});

test("the activity has a rate from the requests that reached disk, even without a final entry", () => {
  const records = [
    timing("a"),
    timing("b", { ttftMs: 1600, streamMs: 2100, decoded: [50, 2000] }),
    timing("c", { decoded: null }),
  ].map((item) => custom(ENTRY.request, item));
  const restore = (...extra) => read(["a", "b", "c"], ...records, ...extra);
  const interrupted = restore();
  assert.deepEqual([interrupted.latestRun.state, interrupted.retainedRate], ["interrupted", 50]);
  const ledger = restore(custom(ENTRY.run, summary));
  assert.deepEqual(
    [ledger.latestRun.state, ledger.runCount, ledger.runTtft.value, ledger.retainedRate],
    ["settled", 1, 600, 50],
  );
  const { minTtftMs, maxTtftMs, effTps, tpotMs, coveredRequests, totalRequests, wallSplit } = ledger.latency();
  assert.deepEqual([minTtftMs, maxTtftMs, effTps, tpotMs, coveredRequests, totalRequests], [800, 1600, 50, 20, 2, 3]);
  assert.deepEqual(wallSplit, { ttftMs: 3200, streamMs: 4300, toolMs: 700, compactionMs: 0 });
  const ended = restore(custom(ENTRY.run, summary), custom(ENTRY.run, { ...summary, run: "next", aborted: true }));
  assert.deepEqual([ended.latestRun.effectiveTps, ended.retainedRate], [null, 50]);
});

test("legacy rates are recomputed from streams of at least two seconds, excluding silent reasoning", () => {
  for (const schemaVersion of [1, 2]) {
    const type = schemaVersion === 1 ? ENTRY.requestV1 : ENTRY.requestV2;
    const record = {
      ...legacy,
      schemaVersion,
      runId: schemaVersion === 1 ? null : "r",
      charactersByKind: { thinking: 0 },
    };
    const rate = (fields) => read(["a"], custom(type, { ...record, ...fields })).covered.rate;
    assert.equal(rate(), 30);
    assert.equal(rate({ streamMs: 1999 }), null);
    assert.equal(rate({ hiddenReasoningTokens: 20 }), 40);
    assert.equal(rate({ rateUnavailable: "unknown-stream-duration" }), null);
  }
});

test("a long wait followed by a short reasoning dump cannot produce a historical speed", () => {
  const dump = {
    ...legacy,
    ttftMs: 50_000,
    streamMs: 3000,
    usage: tokens({ output: 10200, reasoning: 10000 }),
    charactersByKind: { thinking: 11000 },
    hiddenReasoningTokens: 0,
  };
  const ledger = read(["a"], custom(ENTRY.requestV2, dump));
  assert.equal(ledger.covered.rate, null);
  assert.equal(ledger.ttft.value, 50_000);
});

test("an old activity follows its replies, whether saved separately, with a request, or on interruption", () => {
  const run = {
    runId: "r",
    state: "running",
    requestCount: 1,
    ttftMs: 800,
    toolWallMs: 12,
    messageEntryIds: ["a"],
    effectiveTps: 999,
  };
  for (const entry of [
    custom(ENTRY.runV2, run),
    custom(ENTRY.requestV2, { ...legacy, run }),
    custom(ENTRY.trace, { kind: "response_checkpoint", record: { run } }),
    custom(ENTRY.trace, { kind: "request_interrupted", run }),
    custom(ENTRY.trace, { kind: "first_observation", run }),
  ]) {
    const ledger = read(["a"], entry);
    assert.deepEqual([ledger.runCount, ledger.latestRun.state, ledger.runTtft.value], [1, "interrupted", 800]);
    assert.equal(read(["b"], entry).runCount, 0);
  }
  assert.equal(read([], custom(ENTRY.runV2, { ...run, requestCount: 0, messageEntryIds: [] })).runCount, 0);
});
