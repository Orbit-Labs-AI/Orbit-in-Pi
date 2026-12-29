import assert from "node:assert/strict";
import test from "node:test";
import { CodemodeTracker } from "../../src/codemode/codemode-tracker.ts";
import { modelTotals, readSummary } from "../../src/codemode/script-run.ts";
import { tokens } from "../support/pricing.mjs";

const usage = (input, total = 0) =>
  tokens({ input, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total } });
const call = (id, name, more = {}) => ({ id, name, status: "ok", durationMs: 10, ...more });

/** A stored script: one file read and one model asked. */
const result = (n, more = {}) => ({
  toolCallId: `run-${n}`,
  timestamp: 1000 + n,
  details: {
    calls: [
      call(`run-${n}/0`, "read", { args: { path: `file-${n}.ts` } }),
      call(`run-${n}/1`, "models.classify", { args: "google/flash", durationMs: 5, cost: 0.001 }),
    ],
  },
  usage: usage(100, 0.01),
  ...more,
});

test("a running script counts its tools and models as they overlap, and ends with what they took", () => {
  const tracker = new CodemodeTracker(() => undefined);
  tracker.start("s", { code: "await …" }, 1000);
  tracker.startTool("s", "t1", "read", { path: "a" }, 1100);
  tracker.startTool("s", "t2", "bash", undefined, 1200);
  const asked = {
    calls: [
      { id: "m1", name: "models.classify", args: "typesafe/jev", status: "running" },
      { id: "t1", name: "read", status: "running" },
    ],
  };
  assert.equal(tracker.update("s", asked, 1300), true);
  assert.equal(tracker.update("s", asked, 1350), false, "nothing new");
  const { activeCount, liveToolConcurrency, liveModelCallConcurrency, peakConcurrency } = tracker.view();
  assert.deepEqual([activeCount, liveToolConcurrency, liveModelCallConcurrency, peakConcurrency], [1, 2, 1, 3]);
  tracker.endTool("s", "t1", { content: [{ type: "text", text: "contents" }], usage: usage(50, 0.002) }, false, 1500);
  tracker.endTool("s", "t1", undefined, true, 1600);
  tracker.update(
    "s",
    {
      calls: [
        { ...asked.calls[0], status: "ok", durationMs: 250, cost: 0.004 },
        { id: "t2", name: "bash", error: "exit 1" },
      ],
    },
    1600,
  );
  const summary = tracker.finish(
    "s",
    {
      details: { calls: [call("m1", "models.classify"), call("t1", "read"), call("gone", "x")] },
      usage: usage(70, 0.004),
    },
    false,
    2000,
  );
  assert.deepEqual(summary, {
    callId: "s",
    modelUsageTokens: { input: 70, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 70 },
    spanTimings: [[300, 550, 0.004, null], [100, 500, 0.002, 50], null],
    wallMs: 1000,
    peakConcurrency: 3,
    costUsd: 0.004,
  });
  const [run] = tracker.view().executions;
  assert.deepEqual([run.totalWorkMs, run.toolCount, run.modelCallCount], [1450, 2, 1]);
  assert.deepEqual([run.status, run.spans.map(({ status }) => status)], ["ok", ["ok", "ok", "ok"]]);
  assert.equal(tracker.inspect("s", "t1").resultPreview, "contents");
  assert.equal(tracker.inspect("s", "t2").error, "exit 1");
  assert.equal(tracker.view().totalModelCallCostUsd, 0.004);
  assert.equal(tracker.finish("s", undefined, false), undefined, "it ends once");
});

test("a model call that was over before anybody saw it began its duration ago", () => {
  const tracker = new CodemodeTracker(() => undefined);
  tracker.start("s", undefined, 0);
  tracker.update("s", { calls: [call("m", "models.classify", { durationMs: 300 }), call("t", "read")] }, 1000);
  const [run] = tracker.view().executions;
  assert.deepEqual(
    run.spans.map(({ spanId, startOffsetMs, endOffsetMs }) => [spanId, startOffsetMs, endOffsetMs]),
    [["m", 700, 1000]],
    "tools are seen as they start",
  );
});

test("previews of a script and of its arguments are bounded", () => {
  const tracker = new CodemodeTracker(() => undefined);
  tracker.start("s", { code: "x".repeat(100_000) });
  tracker.startTool("s", "w", "write", { path: "big.txt", content: "y".repeat(1_000_000) });
  const { argsText, scriptCode } = tracker.inspect("s", "w");
  assert.ok(argsText.length < 4200 && scriptCode.length < 16_500);
  assert.match(argsText, /"path": "big.txt"[\s\S]*characters omitted/);
});

test("a live view carries the scripts that run, and the full one the finished too", () => {
  const tracker = new CodemodeTracker(() => undefined);
  for (let n = 0; n < 10; n++) {
    tracker.start(`done-${n}`, {});
    tracker.finish(`done-${n}`, {}, false);
  }
  tracker.start("live", {});
  assert.deepEqual(
    tracker.view("running").executions.map(({ callId }) => callId),
    ["live"],
  );
  assert.deepEqual([tracker.view("running").totalExecutions, tracker.view().executions.length], [11, 11]);
});

test("scripts that left memory are read from the session again, a page at a time", () => {
  const stored = new Map();
  const loads = [];
  const tracker = new CodemodeTracker((id) => (loads.push(id), stored.get(id)));
  for (let n = 0; n < 200; n++) {
    stored.set(`entry-${n}`, result(n));
    tracker.restore(result(n), `entry-${n}`);
  }
  const { executions, totalExecutions, firstRun } = tracker.view();
  assert.deepEqual([executions.length, totalExecutions, firstRun, tracker.count], [64, 200, 136, 200]);
  const page = tracker.page(0, 64);
  assert.deepEqual([page.length, page[0].callId, page[63].callId, page[0].spans.length], [64, "run-0", "run-63", 2]);
  assert.equal(loads.length, 64);
  assert.match(tracker.inspect("run-0", "run-0/0").argsText, /file-0\.ts/);
  assert.equal(tracker.page(190, 64).length, 10);
  assert.equal(loads.length, 65, "the newest are in memory");
  stored.clear();
  assert.deepEqual([tracker.page(0, 2), tracker.inspect("run-0")], [[], null], "gone from the session too");
});

test("the result of a script that was followed here adds only its entry, and a call id can come again", () => {
  const tracker = new CodemodeTracker(() => undefined);
  tracker.start("run-1", {});
  tracker.finish("run-1", {}, false);
  tracker.restore(result(1), "entry-1");
  assert.equal(tracker.count, 1);
  tracker.restore(result(1, { isError: true }), "entry-2");
  assert.equal(tracker.count, 2);
  assert.deepEqual(
    tracker.view().executions.map(({ status }) => status),
    ["ok", "error"],
  );
});

test("a stored script shows its times only when its summary kept them", () => {
  const trace = {
    kind: "codemode_summary",
    callId: "run-1",
    modelUsageTokens: { input: 9, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 10 },
    spanTimings: [[5, 25, null, 7], ["bad"]],
    wallMs: 400,
    totalWorkMs: 30,
    peakConcurrency: 2,
    costUsd: 0.02,
    status: "error",
  };
  const timed = new CodemodeTracker(() => undefined);
  timed.restore(result(1), "e", readSummary(JSON.parse(JSON.stringify(trace)), true));
  const [run] = timed.view().executions;
  assert.deepEqual(
    [
      run.wallMs,
      run.peakConcurrency,
      run.status,
      run.costUsd,
      run.modelUsageTokens.totalTokens,
      run.inclusiveUsageTokens,
    ],
    [400, 2, "error", 0.02, 10, undefined],
  );
  assert.deepEqual(
    run.spans.map(({ startOffsetMs, durationMs, tokens: count }) => [startOffsetMs, durationMs, count]),
    [
      [5, 20, 7],
      [null, 5, null],
    ],
  );

  const plain = new CodemodeTracker(() => undefined);
  plain.restore(result(1), "e");
  const [bare] = plain.view().executions;
  assert.deepEqual(
    [bare.wallMs, bare.modelUsageTokens, bare.inclusiveUsageTokens.input, bare.costUsd],
    [0, null, 100, 0.01],
    "its usage holds that of its tools",
  );
  assert.deepEqual(
    bare.spans.map(({ startOffsetMs, durationMs }) => [startOffsetMs, durationMs]),
    [
      [null, 10],
      [null, 5],
    ],
  );
});

test("what the models of a script used is known from its summary, or when it called no tool", () => {
  const totals = { ...usage(100), cost: 0.5 };
  const models = { calls: [call("m", "models.classify")] };
  const summary = (modelUsageTokens) => ({ callId: "s", modelUsageTokens, spanTimings: [], costUsd: 0.1 });
  assert.equal(modelTotals(models, undefined, totals), totals);
  assert.equal(modelTotals(result(1).details, undefined, totals), undefined, "nobody can tell the tools' part");
  assert.equal(modelTotals({}, undefined, totals), undefined);
  assert.equal(modelTotals(models, summary(null), totals), undefined, "it used none");
  const { input, cost } = modelTotals(
    result(1).details,
    summary({ input: 9, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 10 }),
    totals,
  );
  assert.deepEqual([input, cost], [9, 0.1]);
});

test("changes and ticks never bring an older script back into the latest window", () => {
  const tracker = new CodemodeTracker(() => undefined);
  tracker.start("early", {});
  for (let n = 0; n < 80; n++) {
    tracker.start("done-" + n, {});
    tracker.finish("done-" + n, {}, false);
  }
  const current = tracker.view("changed");
  assert.deepEqual(
    current.executions.map(({ callId }) => callId),
    tracker.view().executions.map(({ callId }) => callId),
  );
  assert.equal(current.executions.length, 64);
  tracker.startTool("early", "c", "read", {});
  const tick = tracker.view("running");
  assert.equal(tick.activeCount, 1);
  assert.deepEqual(tick.executions, []);
  assert.deepEqual(tracker.view("changed").executions, []);
  assert.equal(tracker.page(0, 1)[0].spans[0].name, "read");
});
