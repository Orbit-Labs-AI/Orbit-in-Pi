import assert from "node:assert/strict";
import test from "node:test";
import { MODEL, openEngine } from "../support/engine.mjs";
import { metricsSession, reply, usage } from "../support/session.mjs";

test("a translation is listed as the Translator's, for its own model, and no agent's cost is missing from the total", (t) => {
  const s = openEngine(t);
  s.reply("answer", { input: 100, output: 10 });
  s.sm.appendUsage("translator", MODEL.provider, "translator-model", usage, "input");
  s.engine.sync(s.ctx);
  const { agents, telemetry } = s.view;
  const own = agents.byMode.find(({ mode }) => mode === "translator");
  assert.deepEqual([own.label, own.agents, own.nativeIncluded], ["Translator", 1, true]);
  assert.equal(agents.nodes.find(({ mode }) => mode === "translator").tokens.output, 40);
  assert.equal(telemetry.grandTotals.cost, telemetry.nativeTotals.cost);
  assert.equal(telemetry.nativeTotals.output, 50);
  assert.ok(telemetry.perModel.some(({ model }) => model === "translator-model"));
  assert.equal(agents.unresolvedOverlap, false);
});

test("a translation is in the session's cost once, on every branch", async (t) => {
  const s = await metricsSession(t);
  await s.emit("session_start");
  await s.respond();
  const before = s.sm.getLeafId();
  const summary = /IN 240 · OUT 80 · CACHE R 160 W 10 · COST \$0\.01 /;
  s.sm.appendUsage("translator", "fixture", "translator-model", usage, "input");
  assert.match(await s.command(), summary);
  assert.match(await s.details(), /↗ IN 240[^]*↙ OUT 80/);
  s.sm.branch(before);
  await s.emit("session_tree");
  assert.match(await s.command(), summary, "a branch the user left was paid for too");
  await s.emit("session_start");
  assert.match(await s.command(), summary);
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
    await s.respond(message);
  };
  await turn("toolUse", [2000, 400, 0, 60_000]);
  assert.match(s.screen.view(), /COST \$0\.000 +◈ CACHE R 0 · W 0 · HIT —/);
  await turn("stop", [10_000, 2000, 100_000, 112_000]);
  assert.match(await s.command(), /COST \$0 · PLAN ≈\$0\.075/);
  await turn("toolUse", [0, 0, 0, 130_000]);
  assert.match(
    s.screen.view(),
    /COST \$0 · PLAN ≈\$0\.075 +◈ CACHE R 100k · W 0 · HIT 91%/,
    "a parked turn changes neither",
  );
  await turn("stop", [2000, 1000, 8000, 3000], "gemini-4-hydrogen");
  assert.match(await s.command(), /IN 12000 · OUT 3000 · CACHE R 108000 W 0 · COST \$0 · PLAN ≈\$0\.0861 · HIT 80%/);
});
