import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { TelemetryReader } from "../../src/telemetry/reader.ts";
import {
  AgyData,
  callOf,
  ERROR,
  GENERATING,
  mail,
  modelError,
  ownTool,
  prompt,
  RUNNING,
  speaks,
  subagent,
} from "../support/agy-data.mjs";

const MINUTE = 60_000;

function agy(t) {
  const dir = tempDir(t);
  const reader = new TelemetryReader(dir);
  t.after(() => reader.dispose());
  return { reader, data: new AgyData(dir) };
}

test("what an agent did is told step by step, and each step has its whole text", (t) => {
  const { reader, data } = agy(t);
  const read = callOf("read_file", { Path: "/work/queue.ts" });
  const test = callOf("run_command", { CommandLine: "npm test\nexit" });
  const pi = callOf("mcp_pi-bridge_codemode", { code: "return 1" });
  data.write(
    "a",
    mail("Your brief"),
    speaks("I look at the queue.\nThen at its tests.", [read, test, pi]),
    ownTool(read, { result: "1: const queue = [];" }),
    ownTool(test, { status: ERROR, error: "exit status 1" }),
    ownTool(pi, { status: RUNNING }),
    mail(""),
    modelError("No capacity."),
  );
  const steps = reader.readAgentSteps("a").map(({ idx, kind, state, name, about }) => [idx, kind, state, name, about]);
  assert.deepEqual(steps, [
    [0, "input", "done", "", ""],
    [1, "answer", "done", "", "I look at the queue."],
    [2, "tool", "done", "read_file", "queue.ts"],
    [3, "tool", "failed", "run_command", "$ npm test"],
    [4, "tool", "running", "codemode", ""],
    [6, "error", "done", "", "No capacity. · RESOURCE_EXHAUSTED"],
  ]);
  const texts = [1, 2, 3, 99].map((idx) => reader.readStepText("a", idx));
  assert.deepEqual(texts, [
    { text: "I look at the queue.\nThen at its tests." },
    { args: read.args, text: "1: const queue = [];" },
    { args: test.args, text: "exit status 1" },
    undefined,
  ]);
  assert.deepEqual(reader.readAgentSteps("missing"), []);
});

test("a step that runs is looked at again wherever it stands, and a finished one never", (t) => {
  const { reader, data } = agy(t);
  const [build, look] = [callOf("run_command", { CommandLine: "make" }), callOf("read_file", { Path: "a.ts" })];
  data.write("a", speaks("", [build]), ownTool(build, { status: RUNNING }), ownTool(look));
  const before = reader.readAgentSteps("a");
  data.write("a", { ...ownTool(build), idx: 1 });
  const rows = [];
  const { prepare } = DatabaseSync.prototype;
  t.after(() => (DatabaseSync.prototype.prepare = prepare));
  DatabaseSync.prototype.prepare = function counted(sql) {
    const statement = prepare.call(this, sql);
    if (!sql.includes("error_details")) return statement;
    return { all: (...values) => rows[rows.push(statement.all(...values)) - 1] };
  };
  const after = reader.readAgentSteps("a");
  assert.deepEqual([before[1].state, after[1].state, after[2] === before[2]], ["running", "done", true]);
  assert.equal(reader.readAgentSteps("a"), after);
  assert.deepEqual(
    rows.map((found) => found.map(({ idx }) => idx)),
    [[1]],
  );
});

test("an agent is taken for alive while it writes, while a tool of it runs, and for ten minutes of one answer", (t) => {
  const { reader, data } = agy(t);
  const now = Date.now();
  const minutesAgo = () => Math.abs(Math.round((now - reader.agentsSeenAt("root", now)) / MINUTE));
  assert.equal(reader.agentsSeenAt("root", now), 0, "without agents there is nothing to see");
  data.write("root", prompt(), subagent("child"));
  data.write("child", mail("Go", now - 30 * MINUTE), subagent("grandchild"));
  data.age("root", 20);
  assert.equal(minutesAgo(), 20);
  data.write("grandchild", mail("Go"));
  assert.equal(minutesAgo(), 0, "one its agent has started counts as well");
  const answers = (age) =>
    data.write("grandchild", { ...speaks("", [], { at: now - age * MINUTE, status: GENERATING }), idx: 1 });
  for (const [age, seen] of [
    [9, 0],
    [14, 4],
  ]) {
    answers(age);
    // Another moment for each: a file is known by its time.
    data.age("root", 20 + age);
    assert.equal(minutesAgo(), seen, `an answer that began ${age} minutes ago`);
  }
  const build = callOf("run_command", { CommandLine: "make" });
  data.write("child", ownTool(build, { at: now - 60 * MINUTE, status: RUNNING }));
  data.age("root", 20);
  assert.equal(minutesAgo(), 0, "a build may take an hour");
});

test("a worker's step and a message on the board are signs of life of a Swarm", (t) => {
  const { reader, data } = agy(t);
  const now = Date.now();
  const isRecent = () => now - reader.agentsSeenAt("root", now) < MINUTE;
  const quiet = () => {
    data.age("root", 20);
    assert.equal(isRecent(), false);
  };
  data.swarm("root", { w: { conversation_id: "w", role: "worker", phase: "RUNNING", wake_mode: "mentions" } });
  data.write("w", mail("Go"));
  quiet();
  data.write("w", speaks("Looking."));
  assert.equal(isRecent(), true);
  quiet();
  data.post("root", { agent: "w", text: "Found it." });
  assert.equal(isRecent(), true);

  data.write("w", ownTool(callOf("run_command", { CommandLine: "make" }), { status: RUNNING }));
  data.age("root", 20);
  assert.equal(isRecent(), true, "a worker is still building");
  data.swarm("root", { w: { conversation_id: "w", killed: true } });
  quiet();
});
