import assert from "node:assert/strict";
import test from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { ENTRY } from "../../src/contract/entries.ts";
import { AGENT_EVENT_V2 } from "../../src/kit/metrics/contract.ts";
import { reportV2 } from "../support/agents.mjs";
import { MODEL, openEngine } from "../support/engine.mjs";
import { FREE } from "../support/pricing.mjs";
import { recordOf, REPLY } from "../support/requests.mjs";

const save = () => true;

test("the changes a dashboard is sent add up to what the engine knows, whatever happens in the session", (t) => {
  t.mock.method(performance, "now", () => 1000);
  const s = openEngine(t, {
    model: { ...MODEL, cost: { ...MODEL.cost, tiers: [{ ...MODEL.cost, input: 6, inputTokensAbove: 200_000 }] } },
  });
  const dashboard = s.dashboard();
  const same = (what) => {
    s.engine.sync(s.ctx);
    const [shown, known] = dashboard.both();
    assert.deepEqual(shown, known, what);
    return shown;
  };
  s.user("question");
  s.request([{ role: "user", content: "question", timestamp: 1 }]);
  same("a request began");
  s.engine.setWorking(true);
  s.engine.observeContext(203_000, 400_000);
  s.feed.ticked();
  same("its provider counts");

  const call = { type: "toolCall", id: "cm", name: "codemode", arguments: { code: "1" } };
  const usage = { input: 200, output: 100, cacheRead: 300, cacheWrite: 20 };
  const id = s.reply([call], usage, { stopReason: "toolUse", responseModel: "newroute" });
  assert.equal(same("the reply is stored").trajectory.points[0].ttftMs, null);
  s.engine.recordRequest(recordOf(REPLY, { id }));
  s.engine.observeContext(203_000, 400_000);
  const timed = same("its times are known");
  assert.deepEqual(
    [timed.turns[1].ttftMs, timed.trajectory.points[0].ttftMs, timed.model.rates.input, timed.model.responseModel],
    [800, 800, 6, "newroute"],
  );

  s.engine.toolStarted({ toolCallId: "cm", toolName: "codemode", args: { code: "1" } });
  s.engine.toolStarted({ toolCallId: "cm/1", toolName: "read", parentToolCallId: "cm", args: {} });
  s.feed.ticked();
  same("a script runs");
  s.engine.toolEnded({ toolCallId: "cm/1", toolName: "read", parentToolCallId: "cm", result: {}, isError: false });
  s.engine.toolEnded({ toolCallId: "cm", toolName: "codemode", result: {}, isError: false });
  s.result("cm", "codemode", { details: { calls: [{ id: "cm/1", name: "read", durationMs: 1, status: "ok" }] } });
  same("it ended");

  s.engine.receiveReport(reportV2({ sessionId: "session", anchorId: id }), save);
  s.engine.rejectReport();
  s.result("sub", "subagent", {
    details: { mode: "single", results: [{ agent: "a", exitCode: 0, usage: { ...FREE, input: 5, cost: 0.1 } }] },
  });
  assert.equal(same("agents reported").agents.nodes.length, 3);

  s.ctx.ui = { theme: { appearance: "light" } };
  assert.equal(same("Pi has another theme").session.appearance, "light");

  s.engine.recordHttpError(429);
  s.engine.modelChanged(s.ctx);
  s.engine.setGitBranch("main");
  s.sm.appendSessionInfo("A name");
  s.engine.refreshName(s.ctx);
  s.engine.compactionStarted();
  s.sm.appendCompaction("summary", id, 620);
  s.engine.compactionEnded(() => true);
  s.sm.appendModelChange("anthropic", "claude-opus-5-5");
  s.reply("after it", { input: 1 }, { model: "claude-opus-5-5", stopReason: "error" });
  s.engine.setWorking(false);
  const last = same("a compaction, another model, an error");
  assert.deepEqual(
    last.trajectory.events.map(({ kind }) => kind),
    ["retry_http", "compaction", "model_switch", "error"],
  );
  s.sm.branch(id);
  s.engine.restore(s.ctx);
  assert.equal(same("another branch").turns.length, 2);
  assert.deepEqual(new Set(dashboard.deltas.map(({ type }) => type)), new Set(["patch", "live_tick", "snapshot"]));
});

test("a change is sent a moment later together with those beside it, and a dashboard that fails costs the others nothing", async (t) => {
  const s = openEngine(t);
  s.feed.subscribe(() => {
    throw new Error("closed");
  });
  const { deltas } = s.dashboard();
  for (const status of [429, 429, 500]) s.engine.recordHttpError(status);
  assert.equal(deltas.length, 0);
  await until(() => deltas.length, "the patch");
  assert.deepEqual(
    [deltas.length, deltas[0].telemetry.httpErrors, deltas[0].eventsAppend.length],
    [
      1,
      [
        { status: 429, count: 2 },
        { status: 500, count: 1 },
      ],
      3,
    ],
  );
});

test("every entry that changes a figure reaches an open dashboard, also when nothing else happens", (t) => {
  const s = openEngine(t);
  s.user("question");
  const anchorId = s.reply("answer", { input: 100, output: 10 });
  s.engine.sync(s.ctx);
  const dashboard = s.dashboard();
  const arrives = (what, append) => {
    const before = s.engine.version;
    append();
    s.engine.sync(s.ctx);
    const [shown, known] = dashboard.both();
    assert.deepEqual(shown, known, what);
    assert.notEqual(s.engine.version, before, `${what} changed something`);
    return shown.telemetry;
  };
  const cost = { ...FREE, total: 1 };
  const paid = { ...FREE, input: 5, totalTokens: 5, cost };
  const { grandTotals } = arrives("a tool with a bill of its own", () => s.result("a", "read", { usage: paid }));
  assert.ok(grandTotals.cost >= 1);
  const { nativeTotals } = arrives("a translation", () =>
    s.sm.appendUsage("translator", MODEL.provider, MODEL.id, paid, "input"),
  );
  assert.ok(nativeTotals.cost >= 2);
  const report = reportV2({ sessionId: "session", anchorId });
  const { unattributedChildTotals } = arrives("an agent's request", () =>
    s.sm.appendCustomEntry(AGENT_EVENT_V2, report),
  );
  assert.ok(unattributedChildTotals.totalTokens > 0);
  arrives("a warmed cache", () => s.sm.appendUsage("cache_warm", MODEL.provider, MODEL.id, paid));
  arrives("the result of a subagent", () =>
    s.result("c", "subagent", {
      details: { mode: "single", results: [{ agent: "a", exitCode: 0, usage: { ...FREE, input: 5, cost: 0.1 } }] },
    }),
  );
  arrives("an error of the provider", () =>
    s.sm.appendCustomEntry(ENTRY.trace, { schemaVersion: 2, kind: "provider_http_error", status: 429 }),
  );
});

test("a live tick between script starts cannot reverse their order", (t) => {
  const s = openEngine(t);
  const { both } = s.dashboard();
  const start = (toolCallId) => s.engine.toolStarted({ toolName: "codemode", toolCallId, args: {} });
  start("first");
  s.engine.toolEnded({ toolCallId: "first", result: {}, isError: false });
  start("second");
  s.feed.ticked();
  const [shown, actual] = both();
  const ids = (view) => view.codemode.executions.map(({ callId }) => callId);
  assert.deepEqual(ids(actual), ["first", "second"]);
  assert.deepEqual(ids(shown), ids(actual));
});
