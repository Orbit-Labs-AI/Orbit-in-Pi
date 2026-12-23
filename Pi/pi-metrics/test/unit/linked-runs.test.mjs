import assert from "node:assert/strict";
import { mkdirSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { readLinkedRun, runsOf, sweepRuns } from "../../src/linked/linked-runs.ts";
import { LinkedRuns } from "../../src/linked/linked-runs.ts";
import { ParentClaim, ParentReport } from "../../src/linked/parent-report.ts";
import { emptyTotals } from "../../src/usage/totals.ts";
import { agentsFixture } from "../support/agents.mjs";

const spent = (input, cost) => ({ ...emptyTotals(), input, totalTokens: input, cost });
const state = (requests, input, cost = 0, status = "running") => ({
  provider: null,
  model: null,
  requests,
  status,
  tokens: spent(input, cost),
});
const record = (fields = {}) => ({
  schema: 1,
  parentSessionId: "p",
  childSessionId: "c",
  childSessionFile: null,
  mode: "print",
  provider: null,
  model: null,
  requests: 1,
  status: "complete",
  startedAt: "2000-01-01T00:00:00.000Z",
  updatedAt: "2000-01-01T00:00:05.000Z",
  tokens: spent(5, 0.001),
  ...fields,
});

/** The folder of agents, a run that reports to the session "p" there, and that session. */
function world(t) {
  const agentDir = tempDir(t, "pi-metrics-linked-");
  const report = (options = {}) =>
    new ParentReport({
      agentDir,
      parentSessionId: "p",
      childSessionId: "c",
      childSessionFile: null,
      mode: "print",
      history: { requests: 0, tokens: emptyTotals() },
      ...options,
    });
  const parent = (saved = []) => {
    const runs = new LinkedRuns(agentDir, "p");
    for (const run of saved) runs.restore(run);
    runs.read();
    return runs;
  };
  /** Puts a file into the folder of "p", as another release or a crash could have left it. */
  const file = (name, content) => {
    mkdirSync(runsOf(agentDir, "p"), { recursive: true });
    writeFileSync(join(runsOf(agentDir, "p"), name), typeof content === "string" ? content : JSON.stringify(content));
  };
  return { agentDir, report, parent, file, folder: runsOf(agentDir, "p") };
}

const saveAll = (runs) => {
  const saved = [];
  runs.saveFinished((run) => saved.push(run));
  return saved;
};

test("a Pi has a parent only when a command of another session started it, and one run reports to it", () => {
  const taken = (own, env) => ParentClaim.take(own, env)?.parentSessionId;
  assert.equal(taken("child", {}), undefined);
  assert.equal(taken("same", { PI_SESSION_ID: "same" }), undefined);
  assert.equal(taken("child", { PI_SESSION_ID: "bad id\n" }), undefined);
  const env = { PI_SESSION_ID: "parent" };
  const claim = ParentClaim.take("child", env);
  assert.equal(taken("agent-of-the-run", { ...env }), undefined, "what the run starts itself is part of the run");
  assert.equal(taken("grandchild", { ...env, PI_SESSION_ID: "child" }), "child", "unless a command of the run did");
  claim.release();
  assert.equal(taken("next-session-of-the-run", env), "parent");
});

test("a run writes at most once a second while it works, at once when it should, and nothing after its end", (t) => {
  const { report, parent } = world(t);
  const run = report();
  assert.equal(run.due(10_000), true);
  run.update(state(1, 10), 10_000);
  assert.equal(run.due(10_500), false);
  run.update(state(1, 30), 10_600);
  run.end({ ...state(1, 40, 0.01, "complete"), model: "gemini-4-neon" }, 10_700);
  assert.equal(run.due(20_000), false);
  run.update(state(1, 50), 20_000);
  const [agent] = parent().agents;
  assert.deepEqual(
    [agent.status, agent.tokens.input, agent.label, agent.nativeIncluded],
    ["complete", 40, "pi -p · gemini-4-neon", false],
  );
});

test("a run that did nothing leaves no trace, and one in a continued session counts only what it added", (t) => {
  const { report, parent, folder } = world(t);
  const history = { requests: 3, tokens: spent(500, 2) };
  report({ history }).end(state(3, 500, 2, "complete"));
  assert.equal(parent().agents.length, 0);
  assert.throws(() => readdirSync(folder), /ENOENT/);
  const run = report({ history });
  run.update(state(5, 700, 3));
  run.end(state(4, 700, 3, "complete"));
  const [agent] = parent().agents;
  assert.deepEqual(
    [agent.requests, agent.tokens.input, agent.tokens.cost],
    [2, 200, 1],
    "/tree can leave fewer requests than were made",
  );
});

test("runs of one session at the same time each count once, also after a restart and once their files are gone", (t) => {
  const { agentDir, report, parent, folder } = world(t);
  const cost = (runs) => agentsFixture({ linked: runs.agents }).view().unattributed.cost;
  const [a, b] = [report(), report()];
  a.end(state(1, 10, 4, "complete"));
  b.end(state(1, 10, 2, "complete"));
  assert.equal(cost(parent()), 6);
  const saved = saveAll(parent());
  assert.equal(saved.length, 2);
  assert.equal(cost(parent(saved)), 6);
  assert.deepEqual(saveAll(parent(saved)), [], "saved once");
  utimesSync(folder, 1, 1);
  sweepRuns(agentDir);
  report().end(state(1, 10, 3, "complete"));
  assert.equal(cost(parent(saved)), 9);
});

test("a record that breaks the format, is of another session or older than the known one is ignored", (t) => {
  assert.deepEqual(readLinkedRun(record()), record());
  assert.deepEqual(
    readLinkedRun({ ...record(), pid: 1, note: "PRIVATE" }),
    record(),
    "what else is in the file is not kept",
  );
  for (const bad of [
    { schema: 2 },
    { status: "done" },
    { childSessionId: "two words" },
    { updatedAt: "yesterday" },
    { requests: -1 },
    { runId: "" },
    { tokens: spent(-1, 0) },
  ])
    assert.equal(readLinkedRun(record(bad)), undefined);
  const { parent, file } = world(t);
  file("older.json", record());
  file("another.json", record({ parentSessionId: "q", childSessionId: "d" }));
  file("broken.json", "{");
  file("huge.json", { ...record({ childSessionId: "e" }), note: "x".repeat(70_000) });
  const runs = parent([record({ updatedAt: "2000-01-01T00:00:09.000Z", tokens: spent(9, 0.002) })]);
  assert.deepEqual(
    runs.agents.map(({ sessionId, tokens }) => [sessionId, tokens.input]),
    [["c", 9]],
  );
});

test("a fork has the runs of the history it copied", (t) => {
  const { parent } = world(t);
  assert.equal(parent([record({ parentSessionId: "original" })]).agents[0].tokens.cost, 0.001);
});

test("the end of a run is seen even when its two last writes have the same time", (t) => {
  const { report, parent, folder } = world(t);
  const run = report();
  const sameTime = () => utimesSync(join(folder, readdirSync(folder)[0]), 5, 5);
  run.update(state(1, 10), 5000);
  sameTime();
  const runs = parent();
  assert.equal(runs.running, true);
  assert.equal(runs.read(), false, "nothing changed");
  run.end(state(1, 10, 0, "complete"), 5000);
  sameTime();
  assert.equal(runs.read(), true);
  assert.equal(runs.running, false);
});

test("a run that was killed does not run for ever", (t) => {
  const { parent, file } = world(t);
  file("local.json", { ...record({ status: "running" }), pid: process.pid, host: hostname() });
  file("remote.json", { ...record({ status: "running", childSessionId: "far" }), pid: process.pid, host: "elsewhere" });
  const runs = parent();
  t.mock.method(process, "kill", () => {
    throw Object.assign(new Error("gone"), { code: "ESRCH" });
  });
  assert.equal(runs.read(), true);
  assert.deepEqual(
    runs.agents.map(({ sessionId, status }) => [sessionId, status]),
    [
      ["c", "interrupted"],
      ["far", "running"],
    ],
  );
});

test("folders nobody reported to for two weeks are removed", (t) => {
  const { agentDir, report, folder } = world(t);
  report({ parentSessionId: "fresh" }).update(state(0, 0));
  report().update(state(0, 0));
  const past = Date.now() / 1000 - 15 * 24 * 60 * 60;
  utimesSync(folder, past, past);
  sweepRuns(agentDir);
  assert.deepEqual(readdirSync(join(agentDir, "pi-metrics", "children")), [
    runsOf(agentDir, "fresh").split("/").at(-1),
  ]);
});
