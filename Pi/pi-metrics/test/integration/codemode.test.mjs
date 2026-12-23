import assert from "node:assert/strict";
import test from "node:test";
import { ENTRY } from "../../src/contract/entries.ts";
import { SCRIPT_SUMMARY } from "../../src/engine/session-metrics.ts";
import { openEngine } from "../support/engine.mjs";
import { FREE, tokens } from "../support/pricing.mjs";
import { metricsSession } from "../support/session.mjs";

const billed = (input, cost) => tokens({ input, output: 10 * input, cost: { ...FREE, total: cost } });

test("a script leaves one summary in the session, however many tools it called, and nothing of its code", async (t) => {
  const s = await metricsSession(t);
  await s.emit("session_start");
  await s.emit("agent_start");
  await s.emit("context_with_system", { messages: [] });
  const script = { toolCallId: "cm", toolName: "codemode" };
  await s.emit("tool_execution_start", { ...script, args: { code: "SECRET_CODE" } });
  for (let n = 0; n < 30; n++) {
    const nested = { toolCallId: `cm/${n}`, toolName: "read", parentToolCallId: "cm" };
    await s.emit("tool_execution_start", { ...nested, args: { path: "SECRET_PATH" } });
    await s.emit("tool_execution_end", { ...nested, result: { content: "SECRET_FILE" }, isError: false });
  }
  await s.emit("tool_execution_end", { ...script, result: { details: { calls: [] } }, isError: false });
  await s.emit("agent_settled", { aborted: false });
  const [summary, ...more] = s.saved(ENTRY.trace);
  assert.deepEqual([summary.kind, summary.callId, summary.toolCount, more.length], [SCRIPT_SUMMARY, "cm", 30, 0]);
  assert.doesNotMatch(JSON.stringify(s.sm.getEntries()), /SECRET/);
});

test("a script's times and its models' part of the cost are the same when they are read back", (t) => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  for (const asksModel of [false, true]) {
    const s = openEngine(t);
    const nested = [1, 2].map((n) => ({ toolCallId: `cm/${n}`, toolName: "subagent", parentToolCallId: "cm" }));
    const calls = nested.map(({ toolCallId }) => ({ id: toolCallId, name: "subagent", durationMs: 100, status: "ok" }));
    if (asksModel) calls.push({ id: "cm/m", name: "models.classify", durationMs: 10, status: "ok", cost: 1 });
    now = 0;
    s.reply([{ type: "toolCall", id: "cm", name: "codemode", arguments: {} }]);
    s.engine.sync(s.ctx);
    s.engine.toolStarted({ toolCallId: "cm", toolName: "codemode", args: {} });
    for (const call of nested) {
      now += 10;
      s.engine.toolStarted({ ...call, args: {} });
    }
    now = 110;
    for (const call of nested) {
      s.engine.toolEnded({ ...call, result: { usage: billed(1, 1) }, isError: false });
      now += 1;
    }
    now = 140;
    // Pi tells the script's own result what its models used, and stores it with what its tools used added.
    const result = { details: { calls }, usage: asksModel ? billed(1, 1) : undefined };
    const summary = s.engine.toolEnded({ toolCallId: "cm", toolName: "codemode", result, isError: false });
    s.sm.appendCustomEntry(ENTRY.trace, { schemaVersion: 2, kind: SCRIPT_SUMMARY, ...summary });
    s.result("cm", "codemode", { details: { calls }, usage: billed(asksModel ? 3 : 2, asksModel ? 3 : 2) });
    for (const readBack of [false, true]) {
      if (readBack) s.engine.restore(s.ctx);
      const { codemode, agents, telemetry } = s.view;
      const [run] = codemode.executions;
      assert.deepEqual(
        run.spans.slice(0, 2).map(({ startOffsetMs, endOffsetMs }) => [startOffsetMs, endOffsetMs]),
        [
          [10, 110],
          [20, 111],
        ],
      );
      assert.equal(run.modelUsageTokens?.totalTokens ?? 0, asksModel ? 11 : 0);
      const models = agents.nodes.find(({ agentKey }) => agentKey === "codemode:models");
      assert.equal(models?.costUsd ?? 0, asksModel ? 1 : 0);
      assert.equal(telemetry.grandTotals.cost, asksModel ? 3 : 2);
    }
  }
});

test("a stored script keeps each call and its own arguments when nested IDs repeat", (t) => {
  const s = openEngine(t);
  const calls = [
    { id: "t", name: "a", args: "first", durationMs: 10 },
    { id: "t", name: "b", args: "second", durationMs: 25 },
  ];
  s.result("cm", "codemode", { details: { calls } });
  s.engine.restore(s.ctx);
  const [{ callId, toolCount, totalWorkMs, spans }] = s.view.codemode.executions;
  assert.deepEqual([toolCount, totalWorkMs], [2, 35]);
  assert.deepEqual(
    spans.map(({ spanId, name, durationMs }) => [
      name,
      durationMs,
      s.feed.answer({ kind: "codemode", callId, spanId }).argsText,
    ]),
    [
      ["a", 10, "first"],
      ["b", 25, "second"],
    ],
  );
});

test("a script selected from history keeps its own details when another reply reused both IDs", (t) => {
  const s = openEngine(t);
  const script = { toolCallId: "cm", toolName: "codemode" };
  const tool = { toolCallId: "t", toolName: "read", parentToolCallId: "cm" };
  const reply = () => s.reply([{ type: "toolCall", id: "cm", name: "codemode", arguments: {} }]);
  const result = (args) => ({ details: { calls: [{ id: "t", name: "read", args }] } });
  reply();
  s.result("cm", "codemode", result("first"));
  reply();
  s.engine.sync(s.ctx);
  s.engine.toolStarted({ ...script, args: {} });
  s.engine.toolStarted({ ...tool, args: "second" });
  s.engine.toolEnded({ ...tool, result: {}, isError: false });
  const summary = s.engine.toolEnded({ ...script, result: result("second"), isError: false });
  assert.equal(summary.callId, "cm");
  s.sm.appendCustomEntry(ENTRY.trace, { ...summary, kind: SCRIPT_SUMMARY });
  s.result("cm", "codemode", result("second"));
  const saved = s.view.codemode.executions;
  s.engine.restore(s.ctx);
  const read = (runs) =>
    runs.map(({ callId, spans: [{ spanId }] }) => s.feed.answer({ kind: "codemode", callId, spanId }).argsText);
  const { executions } = s.view.codemode;
  assert.deepEqual(read(executions), ["first", "second"]);
  assert.deepEqual(read(saved), ["first", "second"]);
  for (let n = 0; n < 70; n++) s.result(`other-${n}`, "codemode");
  s.engine.restore(s.ctx);
  const page = s.feed.answer({ kind: "page", list: "codemode", start: 0, limit: 2 });
  assert.deepEqual(read(page.items), ["first", "second"]);
  assert.deepEqual(read(executions), ["first", "second"]);
});

test("a summary belongs to its own script, even when an earlier use of its ID had none", (t) => {
  for (const order of ["before", "after", "without replies"]) {
    const s = openEngine(t);
    const reply = () => {
      if (order !== "without replies") s.reply([{ type: "toolCall", id: "cm", name: "codemode", arguments: {} }]);
    };
    const result = (cost) =>
      s.result("cm", "codemode", {
        details: {
          calls: [
            { id: "m", name: "models.classify", cost },
            { id: "t", name: "read" },
          ],
        },
        usage: billed(10, cost + 1),
      });
    const summary = () =>
      s.sm.appendCustomEntry(ENTRY.trace, {
        kind: SCRIPT_SUMMARY,
        callId: "cm",
        runId: "newer",
        spanTimings: [[0, 100, 2, 11], null],
        costUsd: 2,
        modelUsageTokens: { input: 1, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 11 },
      });
    reply();
    result(1);
    reply();
    if (order !== "after") summary();
    result(2);
    if (order === "after") summary();
    s.engine.restore(s.ctx);
    const { codemode, agents } = s.view;
    assert.equal(codemode.totalModelCallCostUsd, 3, order);
    assert.deepEqual(
      codemode.executions.map(({ spans, modelUsageTokens }) => [spans[0].costUsd, modelUsageTokens?.totalTokens]),
      [
        [1, undefined],
        [2, 11],
      ],
      order,
    );
    assert.equal(agents.nodes.find(({ agentKey }) => agentKey === "codemode:models").costUsd, 2);
  }
});

test("scripts of a long session can be read a page at a time, also those that left memory", (t) => {
  const s = openEngine(t);
  for (let n = 0; n < 100; n++) {
    const call = { id: `run-${n}/0`, name: "grep", args: { pattern: `needle-${n}` }, durationMs: 7, status: "ok" };
    s.result(`run-${n}`, "codemode", { details: { calls: [call] } });
  }
  assert.deepEqual([s.view.codemode.executions.length, s.view.listTotals.codemode], [64, 100]);
  const { items } = s.feed.answer({ kind: "page", list: "codemode", start: 0, limit: 100 });
  assert.deepEqual([items.length, items[0].callId, items[0].spans[0].name], [64, "run-0", "grep"]);
  assert.match(s.feed.answer({ kind: "codemode", callId: "run-0", spanId: "run-0/0" }).argsText, /needle-0/);
});
