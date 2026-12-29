import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { ENTRY } from "../../src/contract/entries.ts";
import { runSummary } from "../../src/reports/summary.ts";
import { openEngine } from "../support/engine.mjs";
import { FREE, replyEntry, tokens } from "../support/pricing.mjs";

const spent = tokens({ input: 1, output: 10, cost: { ...FREE, total: 1 } });
const asks = (id, name = "subagent") => ({ type: "toolCall", id, name, arguments: {} });
const details = (agent) => ({
  mode: "single",
  results: [{ agent, exitCode: 0, usage: { ...FREE, input: 1, cost: 1 } }],
});

test("a call id that comes again belongs to the next reply, with an agent and a cost of its own", (t) => {
  const s = openEngine(t);
  for (const name of ["first", "second", "third"]) {
    s.reply([asks("reused")], {}, { usage: spent });
    // Pi has the usage of the second in its totals already.
    s.result("reused", "subagent", { details: details("worker"), ...(name === "second" ? { usage: spent } : {}) });
    s.engine.sync(s.ctx);
  }
  for (const readBack of [false, true]) {
    if (readBack) s.engine.restore(s.ctx);
    const { telemetry, agents } = s.view;
    assert.equal(telemetry.unattributedChildTotals.cost, 2);
    assert.deepEqual(
      agents.nodes.filter(({ agentId }) => agentId === "worker").map(({ nativeIncluded }) => nativeIncluded),
      [false, true, false],
    );
  }
});

test("a continued child file counts earlier calls once, including the calls Pi already charged", async (t) => {
  const sessionFile = join(tempDir(t), "child.jsonl");
  const entries = [{ type: "session", id: "child" }];
  const usage = (cost) => tokens({ input: 100 * cost, output: 20 * cost, cost: { ...FREE, total: cost } });
  for (const cost of [1, 2]) entries.push(replyEntry({ usage: usage(cost) }));
  writeFileSync(sessionFile, entries.map((entry) => JSON.stringify(entry) + "\n").join(""));
  for (const [native, partial] of [
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ]) {
    const s = openEngine(t);
    for (const cost of [1, 2]) {
      const call = "call-" + cost;
      const child = {
        agent: call,
        sessionId: "child",
        sessionFile,
        exitCode: 0,
        usage: partial && cost === 2 ? undefined : usage(cost),
      };
      s.reply([asks(call)]);
      s.result(call, "subagent", {
        details: { mode: "single", results: [child] },
        ...(native && cost === 1 ? { usage: usage(cost) } : {}),
      });
    }
    s.engine.restore(s.ctx);
    assert.equal(s.engine.grandTotals.cost, partial ? 1 : 3);
    await s.engine.readChildSessions();
    assert.deepEqual([s.engine.grandTotals.input, s.engine.grandTotals.cost], [300, 3]);
    assert.deepEqual(
      s.view.agents.nodes.slice(1).map((node) => node.costUsd),
      [1, 2],
    );
  }
});

test("a tool result and a linked report can describe the same run, but two linked runs remain distinct", (t) => {
  const s = openEngine(t);
  s.reply([asks("c")]);
  const child = { agent: "scout", sessionId: "child", usage: { input: 10, cost: 1 } };
  s.result("c", "subagent", { details: { results: [child] } });
  const run = {
    schema: 1,
    parentSessionId: s.sm.getSessionId(),
    childSessionId: "child",
    childSessionFile: null,
    mode: "print",
    requests: 1,
    status: "complete",
    provider: null,
    model: null,
    startedAt: new Date(0).toISOString(),
    updatedAt: new Date(1000).toISOString(),
    tokens: tokens({ input: 10, cost: 1, reasoning: 0, cacheWrite1h: 0, imageOutput: 0 }),
  };
  for (const n of [1, 2]) {
    s.sm.appendCustomEntry(ENTRY.linked, { ...run, runId: "run-" + n });
    s.engine.restore(s.ctx);
    assert.deepEqual([s.engine.grandTotals.cost, s.engine.grandTotals.input], [n, 10 * n]);
    assert.equal(s.view.telemetry.unresolvedOverlap, true, "the tool does not identify the run");
  }
});

test("usage an extension reports beside a tool counts once, and is told apart from a warmed cache and a translation", (t) => {
  const cases = [
    { kind: "cache_warm", costs: [2, 3], unresolved: false },
    { kind: "translator", costs: [2, 3], unresolved: false },
    { kind: "translator", beside: true, nested: true, costs: [2, 3], unresolved: false },
    { kind: "subagent", costs: [2, 2], unresolved: true },
    { kind: "subagent", beside: true, costs: [2, 2], unresolved: true },
    { kind: "subagent", nested: true, costs: [2, 2], unresolved: true },
    { kind: "subagent", beside: true, nested: true, named: true, costs: [2, 2], unresolved: false },
  ];
  for (const { kind, beside, nested, named, costs, unresolved } of cases) {
    const s = openEngine(t);
    const id = "call_X|fc_Y";
    const call = nested ? `${id}/1` : id;
    const others = beside ? [asks("read", "read")] : [];
    s.reply([asks(id, nested ? "codemode" : "subagent"), ...others], {}, { usage: spent });
    s.sm.appendUsage(kind, "anthropic", "claude-sonnet-4-5", spent, named ? `toolCallId:${call}` : "reviewer");
    s.engine.sync(s.ctx);
    if (nested)
      s.engine.nestedToolEnded(call, "subagent", { details: details("reviewer") }, false, (type, data) => {
        assert.equal(type, ENTRY.children);
        s.sm.appendCustomEntry(type, data);
        return true;
      });
    else s.result(call, "subagent", { details: details("reviewer") });
    for (const readBack of [false, true]) {
      if (readBack) s.engine.restore(s.ctx);
      const { telemetry, agents } = s.view;
      const what = JSON.stringify({ kind, beside, nested, named, readBack });
      assert.deepEqual([telemetry.nativeTotals.cost, telemetry.grandTotals.cost], costs, what);
      const node = agents.nodes.find(({ agentId, source }) => agentId === "reviewer" && source === "subagent");
      assert.deepEqual([node.nativeIncluded, Boolean(node.unresolvedOverlap)], [Boolean(named), unresolved], what);
      assert.equal(agents.byMode.find(({ mode }) => mode === "subagent").costUsd, 1, what);
      assert.equal(/Unresolved overlap/.test(runSummary(s.engine, s.ctx)), unresolved, what);
    }
  }
});
