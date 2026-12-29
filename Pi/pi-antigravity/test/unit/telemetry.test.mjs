import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { TelemetryReader } from "../../src/telemetry/reader.ts";
import { AgyData, answer, compaction, prompt, RUNNING, subagent, toolCall } from "../support/agy-data.mjs";

const NEON = { slug: "gemini-4-neon", label: "Gemini Neon (High)" };

function agy(t) {
  const dir = tempDir(t);
  const reader = new TelemetryReader(dir);
  t.after(() => reader.dispose());
  return { reader, data: new AgyData(dir), steps: (id, after = -1) => reader.readNewSteps(id, after) };
}

test("a step tells its tokens, its model, its times and its price, whatever model ran it", (t) => {
  const { reader, data, steps } = agy(t);
  data.write(
    "c",
    prompt(),
    answer({
      ...NEON,
      input: 2500,
      output: 300,
      reasoning: 160,
      cacheRead: 10_000,
      ttftMs: 1500,
      streamMs: 400,
      contextLimit: 512_000,
    }),
    toolCall(),
    answer({
      slug: "gemini-flash-worker-agy",
      label: "Gemini Flash Worker",
      model: 1669,
      input: 1000,
      output: 120,
      reasoning: 40,
    }),
  );
  const [planner, worker] = steps("c");
  const { cost, startedAtMs: _start, endedAtMs: _end, ...facts } = planner;
  assert.deepEqual(facts, {
    stepIdx: 1,
    modelEnum: 1535,
    modelSlug: "gemini-4-neon",
    modelLabel: "Gemini Neon (High)",
    inputTokens: 2500,
    outputTokens: 300,
    reasoningTokens: 160,
    cacheReadTokens: 10_000,
    cacheWriteTokens: 0,
    totalTokens: 12_800,
    contextLimit: 512_000,
    ttftMs: 1500,
    streamMs: 400,
  });
  assert.ok(Math.abs(cost.total - (2500 * 3 + 300 * 15 + 10_000 * 0.15) / 1e6) < 1e-9);
  assert.equal(worker.stepIdx, 3);
  assert.ok(
    Math.abs(worker.cost.total - (1000 * 0.75 + 120 * 3.75) / 1e6) < 1e-12,
    "the worker has a price of its own",
  );
  assert.deepEqual(
    steps("c", 1).map(({ stepIdx }) => stepIdx),
    [3],
  );
  assert.deepEqual(steps("c", 3), []);
  const context = reader.readContextBreakdown("c");
  assert.deepEqual(
    [
      context.occupancyTokens,
      context.contextWindow,
      context.compactionLimit,
      context.stepCount,
      context.reasoningTokens,
    ],
    [worker.totalTokens, 1_048_576, 512_000, 2, 200],
  );
});

test("what a Claude step wrote to the cache shows in what the next one reads, and costs its surcharge only", (t) => {
  const { data, steps } = agy(t);
  const opus = { slug: "claude-opus-5-5", label: "Claude Opus 5.5 (High)", model: 1402 };
  data.write(
    "c",
    answer({ ...opus, input: 100_000, output: 0, cacheRead: 0 }),
    answer({ ...opus, input: 0, output: 1, cacheRead: 100_000 }),
  );
  const [first, second] = steps("c");
  assert.equal(first.cost.cacheWrite, 0);
  assert.ok(Math.abs(second.cost.cacheWrite - 0.1) < 1e-9, "5 dollars to write, less the 4 it was billed as input");
  assert.equal(second.cacheWriteTokens, 0, "the tokens themselves stay where AGY counts them");
});

test("a conversation is decoded once: an unchanged database is not queried, and later rows are read alone", (t) => {
  const { reader, data, steps } = agy(t);
  data.write("c", ...Array.from({ length: 300 }, () => answer(NEON)));
  const first = steps("c");
  assert.equal(first.length, 300);
  const queries = [];
  const { prepare } = DatabaseSync.prototype;
  t.after(() => (DatabaseSync.prototype.prepare = prepare));
  DatabaseSync.prototype.prepare = function counted(sql) {
    const statement = prepare.call(this, sql);
    if (!sql.startsWith("SELECT")) return statement;
    return { all: (...values) => queries[queries.push(statement.all(...values)) - 1] };
  };
  steps("c", 200);
  reader.readContextBreakdown("c");
  assert.deepEqual(queries, []);
  DatabaseSync.prototype.prepare = prepare;
  data.write("c", answer(NEON));
  DatabaseSync.prototype.prepare = function counted(sql) {
    const statement = prepare.call(this, sql);
    return { all: (...values) => queries[queries.push(statement.all(...values)) - 1] };
  };
  const next = steps("c");
  assert.equal(next.length, 301);
  assert.equal(next[0], first[0], "settled steps are not decoded again");
  assert.ok(
    queries.every((rows) => rows.length <= 1),
    "the newest index, one generation, one step",
  );
});

test("nothing is billed at or behind a step AGY is still writing, whose last numbers are to come", (t) => {
  const { data, steps } = agy(t);
  data.write("c", answer({ input: 10 }), answer({ input: 1, status: RUNNING }), answer({ input: 30 }));
  assert.deepEqual(
    steps("c").map(({ inputTokens }) => inputTokens),
    [10],
  );
  data.write("c", { ...answer({ input: 20 }), idx: 1 });
  assert.deepEqual(
    steps("c", 0).map(({ inputTokens }) => inputTokens),
    [20, 30],
  );
});

test("a step a killed agy left unfinished holds back the steps of later prompts only until one is answered", (t) => {
  const { data, steps } = agy(t);
  data.write("c", prompt(), answer({ status: RUNNING }), prompt());
  assert.deepEqual(steps("c"), []);
  data.write("c", answer());
  assert.deepEqual(
    steps("c").map(({ stepIdx }) => stepIdx),
    [1, 3],
  );
  data.write("c", answer());
  assert.deepEqual(
    steps("c", 3).map(({ stepIdx }) => stepIdx),
    [4],
  );
});

test("a model AGY notes a moment after the step reaches the step", (t) => {
  const { data, steps } = agy(t);
  const { generation, ...step } = answer(NEON);
  data.write("c", answer(NEON), step);
  assert.equal(steps("c")[1].modelSlug, "");
  data.write("c", { ...step, idx: 1, generation });
  assert.equal(steps("c")[1].modelSlug, "gemini-4-neon");
});

test("a rewound conversation is read anew", (t) => {
  const { data, steps } = agy(t);
  data.write("c", answer({ input: 1 }), answer({ input: 2 }), answer({ input: 3 }));
  assert.equal(steps("c").length, 3);
  data.truncate("c", 0);
  assert.deepEqual(
    steps("c").map(({ inputTokens }) => inputTokens),
    [1],
  );
  data.write("c", answer({ input: 9 }));
  assert.deepEqual(
    steps("c").map(({ inputTokens }) => inputTokens),
    [1, 9],
  );
});

test("AGY's own compactions are no answers, and are counted apart", (t) => {
  const { reader, data, steps } = agy(t);
  data.write("c", answer({ input: 5 }), compaction({ input: 900 }), answer({ input: 6 }));
  assert.deepEqual(
    steps("c").map(({ inputTokens }) => inputTokens),
    [5, 6],
  );
  assert.deepEqual(
    reader.readCompactionSteps("c", -1, 2).map(({ inputTokens }) => inputTokens),
    [900],
  );
  assert.deepEqual(reader.readCompactionSteps("c", -1, 0), []);
  assert.equal(reader.readContextBreakdown("c").compactionCount, 1);
});

test("the conversations a turn started are named with their role once AGY has the result of the call", (t) => {
  const { reader, data } = agy(t);
  const started = () =>
    reader.readChildren("root").map(({ conversationId, role, tool }) => [conversationId, role, tool]);
  data.write("root", prompt(), subagent("child-a", { role: "Reviewer", status: RUNNING }));
  assert.deepEqual(started(), []);
  data.write(
    "root",
    { ...subagent("child-a", { role: "Reviewer", prompt: 'Check {"conversationId": "example"}.' }), idx: 1 },
    subagent("child-b"),
    subagent("no-child", { role: "Reader", tool: "read_file" }),
  );
  assert.deepEqual(started(), [
    ["child-a", "Reviewer", "invoke_subagent"],
    ["child-b", undefined, "invoke_subagent"],
  ]);
});

test("a conversation without a database, or with one that is none, has no steps", (t) => {
  const { reader, steps } = agy(t);
  assert.deepEqual(steps("missing"), []);
  assert.equal(reader.hasConversation("missing"), false);
  assert.equal(reader.readInputs("missing"), undefined);
  assert.equal(reader.lastStep("missing"), -1);
});
