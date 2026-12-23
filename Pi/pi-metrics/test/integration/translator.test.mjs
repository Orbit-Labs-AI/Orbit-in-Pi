import assert from "node:assert/strict";
import test from "node:test";
import { metricsSession, reply, usage } from "../support/session.mjs";
import { translatorReceipt } from "../support/translator-fixture.mjs";

const RECEIPT = "orbit.translator.usage.v1";
const receipt = (s, overrides) => s.sm.appendCustomEntry(RECEIPT, translatorReceipt(overrides));
/** The part of a report between the Translator's heading and the agents'. */
const section = (text) => text.split("Translator reported usage")[1].split("Other agents")[0];

test("the Translator's receipts are a section of their own over the whole session, and move nothing of Pi's", async (t) => {
  const s = await metricsSession(t);
  await s.emit("session_start");
  await s.respond();
  const own = JSON.stringify(s.requests);
  const footer = s.screen.view();
  const before = s.sm.getLeafId();
  assert.match(section(await s.command()), /Unavailable — no valid receipts/);
  receipt(s);
  receipt(s);
  receipt(s, { requestId: "unknown", direction: "subagent", usage: null, status: "error" });
  s.sm.appendCustomEntry("translator-outcome", { usage });
  const count = s.sm.getEntryCount();
  const check = (text) => {
    assert.match(text, /Native usage · whole session \(all branches\)[^]*IN 120/);
    assert.match(section(text), /whole session \(all branches\) · separate from native totals/);
    assert.match(section(text), /Recorded attempts: 2 · reported 1 · unreported 1/);
    assert.match(section(text), /Reported subtotal only: IN 100 · OUT 40 · CACHE R 10 W 5 · COST \$0\.004/);
    assert.match(section(text), /subagent · error .*Usage unreported — not free/);
    assert.match(section(text), /1 duplicate/);
  };
  check(await s.command());
  check(await s.details());
  assert.equal(s.screen.view(), footer);
  assert.equal(JSON.stringify(s.requests), own);
  s.sm.branch(before);
  await s.emit("session_tree");
  check(await s.command());
  await s.emit("session_start");
  check(await s.details());
  assert.equal(s.sm.getEntryCount(), count, "reading writes nothing");
  s.ctx.mode = "rpc";
  check(await s.command("details"));
});

test("missing, broken and zero receipts are told apart from a free translation", async (t) => {
  const s = await metricsSession(t, { flags: { "metrics-no-footer": true } });
  await s.emit("session_start");
  assert.match(section(await s.details()), /Reporting starts after a receipt-capable Translator upgrade/);
  receipt(s, { usage: null });
  receipt(s, { requestId: "bad", usage: {} });
  receipt(s, { requestId: "injection", provider: "PRIVATE\x1b[2J" });
  const unreported = section(await s.command());
  assert.match(unreported, /reported 0 · unreported 1[^]*Usage unreported — not free[^]*2 malformed/);
  assert.doesNotMatch(unreported, /COST \$0|PRIVATE|\x1b/);
  const free = translatorReceipt({ requestId: "zero" }).usage;
  receipt(s, {
    requestId: "zero",
    usage: { ...free, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  });
  assert.match(section(await s.details()), /reported 1 · unreported 1[^]*COST \$0[^]*not proof of free requests/);
});

test("the session's own totals follow every branch, and a tool's reported usage is part of them", async (t) => {
  const s = await metricsSession(t);
  await s.emit("session_start");
  await s.respond();
  s.sm.appendMessage({
    role: "toolResult",
    toolCallId: "call",
    toolName: "subagent",
    content: [],
    usage,
    isError: false,
    timestamp: 2,
  });
  receipt(s);
  const details = await s.details();
  assert.match(details, /↗ IN 240[^]*↙ OUT 80/);
  assert.doesNotMatch(details.split("Native usage")[0], /↗ IN|↙ OUT/, "they are not the current activity's");
  assert.match(await s.command(), /IN 240 · OUT 80 · CACHE R 160 W 10 · COST \$0\.01/);
  assert.equal(s.requests.length, 1);
});

test("Antigravity's replies cost what their model costs upstream, and a parked turn keeps the last cache hit", async (t) => {
  const free = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
  const s = await metricsSession(t, {
    context: { model: { provider: "antigravity", id: "gemini-4-neon", contextWindow: 1_000_000 } },
    models: [
      { provider: "antigravity", id: "gemini-4-neon", cost: free },
      { provider: "google", id: "gemini-4-neon", cost: { input: 3, output: 15, cacheRead: 0.15, cacheWrite: 0 } },
      {
        provider: "google",
        id: "gemini-4-hydrogen",
        cost: { input: 1.5, output: 7.5, cacheRead: 0.075, cacheWrite: 0 },
      },
    ],
  });
  await s.emit("session_start");
  const turn = async (stopReason, [input, output, cacheRead, totalTokens], model = "gemini-4-neon") => {
    const counted = { input, output, cacheRead, cacheWrite: 0, totalTokens, cost: { ...free } };
    const message = reply({ provider: "antigravity", api: "agy-bridge", model, stopReason, usage: counted });
    return (await s.respond(message)).record.usage.cost.total;
  };
  assert.equal(await turn("toolUse", [2000, 400, 0, 60_000]), 0, "an estimate before the real usage is not billed");
  assert.match(s.screen.view(), /COST \$0\.000 +◈ CACHE R 0 · W 0 · HIT —/);
  assert.ok(Math.abs((await turn("stop", [10_000, 2000, 100_000, 112_000])) - 0.075) < 1e-10);
  await turn("toolUse", [0, 0, 0, 130_000]);
  assert.match(
    s.screen.view(),
    /COST \$0\.075 API-eq +◈ CACHE R 100k · W 0 · HIT 91%/,
    "a parked turn changes neither",
  );
  const streamed = await turn("stop", [2000, 1000, 8000, 3000], "gemini-4-hydrogen");
  assert.ok(Math.abs(streamed - 0.0111) < 1e-10);
  assert.match(await s.command(), /IN 12000 · OUT 3000 · CACHE R 108000 W 0 · COST \$0\.0861 API-eq · HIT 80%/);
});
