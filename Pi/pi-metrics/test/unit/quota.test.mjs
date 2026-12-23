import assert from "node:assert/strict";
import test from "node:test";
import { readQuotaReport } from "../../src/contract/quota-report.ts";
import { QuotaLedger } from "../../src/quota/quota-ledger.ts";
import { quotaChip, quotaDetails, quotaPercent } from "../../src/quota/quota-text.ts";
import { close } from "../support/pricing.mjs";

const bucket = (id, window, remainingFraction, resetAt = null) => ({ id, window, remainingFraction, resetAt });
const report = (fraction, time = "12:00", overrides = {}) => ({
  version: 1,
  source: "pi-antigravity",
  sessionId: "s",
  provider: "antigravity-1",
  observedAt: `2000-01-01T${time}:00.000Z`,
  groups: [{ name: "Gemini Models", buckets: [bucket("gemini-5h", "5h", fraction)] }],
  ...overrides,
});

test("a quota report outside the contract is not kept", () => {
  assert.deepEqual(readQuotaReport(report(0.5)), report(0.5));
  for (const bad of [
    report(1.5),
    report(-0.1),
    report(NaN),
    report(0.5, "12:00", { version: 2 }),
    report(0.5, "12:00", { extra: true }),
    report(0.5, "12:00", { provider: "two words" }),
    report(0.5, "12:00", { observedAt: "later" }),
    report(0.5, "12:00", { groups: [{ name: "x\x1b[31m", buckets: [] }] }),
    report(0.5, "12:00", { groups: [{ name: "x", buckets: [{ ...bucket("a", null, 1), secret: 1 }] }] }),
    report(0.5, "12:00", { groups: Array(17).fill({ name: "x", buckets: [] }) }),
  ])
    assert.equal(readQuotaReport(bad), undefined);
});

test("decreases of an account add up between its reports, and a refill is none", () => {
  const ledger = new QuotaLedger();
  const first = () => ledger.views[0].groups[0].buckets[0];
  assert.equal(ledger.observe(report(0.9)), true);
  assert.equal(first().decrease, null, "one reading compares with nothing");
  assert.equal(ledger.observe(report(0.9, "12:01")), false, "the same again");
  assert.equal(ledger.observe(report(0.5, "12:00")), false, "older than the last");
  ledger.observe(report(0.85, "12:02"));
  ledger.observe(report(null, "12:03"));
  ledger.observe(report(0.8, "12:04"));
  close(first().decrease, 0.1);
  assert.equal(first().refilled, false);
  ledger.observe(report(1, "17:00"));
  assert.equal(first().refilled, true);
  close(first().decrease, 0.1);
  assert.match(
    quotaDetails(ledger).join("\n"),
    /5h: 100\.000% left · account decrease between observations 10\.000% \(refilled in between\)/,
  );
});

test("the footer shows the limits the model in use falls under, the shortest window first", () => {
  const ledger = new QuotaLedger();
  const gemini = {
    name: "Gemini Models",
    models: ["gemini-4-neon"],
    buckets: [bucket("w", "weekly", 1), bucket("h", "5h", 0.99125), bucket("none", "daily", null)],
  };
  const claude = { name: "Claude and GPT models", models: ["claude-opus-5-5"], buckets: [bucket("c5", null, 0.25)] };
  ledger.observe(report(0, "12:00", { groups: [gemini, claude] }));
  assert.equal(quotaChip(ledger.groupFor("antigravity-1", "gemini-4-neon")), "5h 99.125% · wk 100.000%");
  assert.equal(quotaChip(ledger.groupFor("antigravity-1", "claude-opus-5-5")), "c5 25.000%");
  for (const [provider, model] of [
    ["antigravity-1", "unknown"],
    ["antigravity-2", "gemini-4-neon"],
    [],
    ["antigravity-1"],
  ])
    assert.equal(ledger.groupFor(provider, model), undefined, "another model's limits never stand in");
});

test("a small change shows, and a part is never all or nothing", () => {
  const shown = {
    1: "100.000%",
    0: "0.000%",
    0.123456: "12.346%",
    0.87654: "87.654%",
    0.999996: "99.999%",
    0.000004: "0.001%",
    1.352: "135.200%",
  };
  for (const [fraction, text] of Object.entries(shown)) assert.equal(quotaPercent(Number(fraction)), text);
});
