import assert from "node:assert/strict";
import test from "node:test";
import { ContextMeter } from "../../src/context/context-meter.ts";
import { contextTokens } from "../../src/usage/totals.ts";
import { entry, replyEntry, tokens } from "../support/pricing.mjs";

const counted = (total, fields) => replyEntry({ usage: tokens({ input: total }), ...fields });
const user = (content) => entry({ type: "message", message: { role: "user", content, timestamp: 1 } });
const usage = (tokenCount, contextWindow = 1000) => ({ tokens: tokenCount, contextWindow, percent: null });

/** A branch of these entries, and what Pi says of it. */
function meterOf(entries, answer) {
  const meter = new ContextMeter();
  for (const item of entries) meter.follow(item);
  meter.set(answer);
  return meter;
}

test("what a request took is its provider's total, or the sum of its parts", () => {
  assert.equal(contextTokens({ input: 10, output: 5, cacheRead: 100, cacheWrite: 0, totalTokens: 117 }), 117);
  assert.equal(contextTokens({ input: 10, output: 5, cacheRead: 100, cacheWrite: 1, totalTokens: 0 }), 116);
  assert.equal(contextTokens({ input: NaN, output: 5 }), 5);
  assert.equal(contextTokens(undefined), 0);
});

test("the count of a provider and Pi's estimate of what came after it stand apart", () => {
  const branch = [user("q"), counted(5300), counted(900, { stopReason: "aborted" }), counted(0), user("next")];
  assert.deepEqual(meterOf(branch, usage(6100)).reading, {
    tokens: 5300,
    pending: 800,
    contextWindow: 1000,
    percent: 530,
    basis: "reported",
  });
  assert.equal(meterOf(branch, usage(5000)).reading.pending, 0);
  for (const forgets of ["compaction", "context_edit"]) {
    const { basis, tokens: shown } = meterOf([...branch, entry({ type: forgets })], usage(6100)).reading;
    assert.deepEqual([basis, shown], ["estimated", 6100], forgets);
  }
  assert.equal(meterOf(branch, usage(null)).reading.tokens, null, "after a compaction Pi does not know either");
  assert.equal(meterOf(branch, null).reading, null);
});

test("an entry moves the count on without asking Pi, unless it rewrites the context", () => {
  const meter = meterOf([counted(100)], usage(100));
  const next = (item) => {
    meter.follow(item);
    return meter.advance(item);
  };
  assert.equal(next(user("four characters each")), true);
  assert.deepEqual([meter.reading.tokens, meter.reading.pending], [100, 5]);
  assert.equal(next(counted(400)), true);
  assert.deepEqual([meter.reading.tokens, meter.reading.pending], [400, 0]);
  assert.equal(next(entry({ type: "custom", customType: "note" })), false);
  assert.equal(next(entry({ type: "compaction", summary: "s" })), false);
  assert.equal(meter.outdated, true);
  assert.equal(next(user("more")), false, "until Pi has answered");
});

test("what a provider says while it answers shows at once, and leaves the stored count alone", () => {
  const meter = meterOf([counted(100)], usage(100));
  assert.equal(meter.observe(0), false);
  assert.equal(meter.observe(250), true);
  assert.deepEqual([meter.reading.basis, meter.reading.percent, meter.stored.tokens], ["live", 25, 100]);
  assert.equal(meter.observe(250), false);
  assert.equal(meter.observe(250, 500), true, "another window");
  assert.equal(new ContextMeter().observe(250), false, "a share of what?");
});
