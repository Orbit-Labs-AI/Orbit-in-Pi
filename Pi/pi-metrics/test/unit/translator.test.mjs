import assert from "node:assert/strict";
import test from "node:test";
import { readReceipt } from "../../src/contract/translator-receipt.ts";
import { TranslatorLedger } from "../../src/translator/translator-ledger.ts";
import { translatorReceipt as receipt } from "../support/translator-fixture.mjs";

const TOTALS = { input: 100, output: 40, cacheRead: 10, cacheWrite: 5, cost: 0.004 };
const withUsage = (change) => {
  const changed = receipt();
  change(changed.usage);
  return changed;
};
const read = (...receipts) => {
  const ledger = new TranslatorLedger();
  for (const item of receipts) ledger.read(item);
  return ledger;
};

test("a receipt is complete and sound, or it does not count", () => {
  const sent = receipt();
  const kept = readReceipt(sent);
  assert.deepEqual(kept, sent);
  sent.usage.cost.total = 900;
  assert.equal(kept.usage.cost.total, 0.004);
  const minimal = withUsage((usage) => {
    delete usage.reasoning;
    delete usage.cacheWrite1h;
  });
  assert.deepEqual(readReceipt(minimal), minimal, "what was not reported is not made up");
  const full = withUsage((usage) =>
    Object.assign(usage, { imageOutput: 40, cost: { ...usage.cost, totalFromProvider: true } }),
  );
  assert.deepEqual(readReceipt(full), full);
  assert.equal(readReceipt(receipt({ usage: null, status: "error" })).usage, null);

  const missing = Object.keys(receipt()).map((key) => {
    const { [key]: _gone, ...rest } = receipt();
    return rest;
  });
  const counts = ["input", "output", "cacheRead", "cacheWrite", "totalTokens", "reasoning", "cacheWrite1h"];
  const wrongCounts = counts.flatMap((key) =>
    [-1, 0.5, "40", NaN, 2 ** 53, null].map((value) => withUsage((usage) => (usage[key] = value))),
  );
  const wrongCosts = ["input", "total"].flatMap((key) =>
    [-1, "0", Infinity, undefined].map((value) => withUsage((usage) => (usage.cost[key] = value))),
  );
  for (const bad of [
    null,
    [],
    "receipt",
    ...missing,
    ...wrongCounts,
    ...wrongCosts,
    receipt({ version: 2 }),
    receipt({ nativeAccounting: true }),
    receipt({ requestId: "" }),
    receipt({ model: "x".repeat(257) }),
    receipt({ provider: "x\x1b[2J" }),
    receipt({ model: "x\u202eevil" }),
    receipt({ direction: "sideways" }),
    receipt({ prompt: "PRIVATE" }),
    withUsage((usage) => (usage.content = "PRIVATE")),
    withUsage((usage) => (usage.cost.raw = "PRIVATE")),
    withUsage((usage) => (usage.cost.totalFromProvider = "yes")),
    withUsage((usage) => (usage.cost = null)),
    withUsage((usage) => (usage.reasoning = 41)),
    withUsage((usage) => (usage.imageOutput = 41)),
    withUsage((usage) => (usage.cacheWrite1h = 6)),
  ])
    assert.equal(readReceipt(bad), undefined, JSON.stringify(bad));
});

test("every attempt counts, one that failed too, and one nobody reported is not free", () => {
  const { summary, groups } = read(
    receipt(),
    receipt({ requestId: "retry", status: "error" }),
    receipt({ requestId: "answer", direction: "output" }),
    receipt({ requestId: "child", direction: "subagent", status: "aborted", usage: null }),
    { usage: {} },
  );
  const { totals, ...counts } = summary;
  assert.deepEqual(counts, { attempts: 4, reported: 3, unreported: 1, invalid: 1, duplicates: 0, conflicts: 0 });
  assert.deepEqual([totals.input, totals.output], [300, 120]);
  assert.deepEqual(
    groups.map(({ direction, status, totals: own }) => [direction, status, own?.output ?? null]),
    [
      ["input", "translated", 40],
      ["input", "error", 40],
      ["output", "translated", 40],
      ["subagent", "aborted", null],
    ],
  );
  assert.equal(read().summary.totals, null);
  const free = withUsage((usage) =>
    Object.assign(usage, {
      input: 0,
      output: 0,
      reasoning: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    }),
  );
  assert.equal(read(free).summary.totals.cost, 0, "a reported zero is a report");
});

test("a copy of a receipt counts once, and two that contradict each other count for nothing", () => {
  const { total, ...parts } = receipt().usage.cost;
  const reordered = withUsage((usage) => (usage.cost = { total, ...parts }));
  assert.deepEqual(
    [read(receipt(), receipt(), reordered).summary.duplicates, read(receipt(), reordered).summary.totals],
    [2, TOTALS],
  );
  for (const other of [
    receipt({ provider: "other" }),
    receipt({ direction: "output" }),
    receipt({ status: "error" }),
    receipt({ usage: null }),
  ]) {
    const all = [receipt(), other, receipt(), other, receipt({ requestId: "independent" })];
    for (const order of [all, all.toReversed()]) {
      const { attempts, conflicts, duplicates, totals } = read(...order).summary;
      assert.deepEqual([attempts, conflicts, duplicates, totals], [1, 1, 2, TOTALS]);
    }
  }
});

test("sums too large to be exact are not shown", () => {
  const large = withUsage((usage) => (usage.input = Number.MAX_SAFE_INTEGER));
  const { reported, totals } = read(large, { ...large, requestId: "second" }).summary;
  assert.deepEqual([reported, totals], [2, null]);
});
