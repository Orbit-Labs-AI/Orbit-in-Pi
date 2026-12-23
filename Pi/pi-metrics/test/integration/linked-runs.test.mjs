import assert from "node:assert/strict";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { setEnv, tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { ParentReporter } from "../../src/feeds/parent-reporter.ts";
import { LinkedRuns } from "../../src/linked/linked-runs.ts";
import { openEngine } from "../support/engine.mjs";
import { agentFolder } from "../support/extension.mjs";
import { replyEntry } from "../support/pricing.mjs";
import { metricsSession, reply, usage } from "../support/session.mjs";

const LINKED = "orbit.pi-metrics.linked.v1";
const bashEnds = (s, toolCallId = "bash") =>
  s.emit("tool_execution_end", { toolCallId, toolName: "bash", result: { content: [] }, isError: false });

/** A session, and `run` for a `pi -p` that its shell starts: Pi gives commands the session's PI_SESSION_ID. */
async function parentSession(t) {
  const { agentDir } = agentFolder(t);
  setEnv(t, { PI_SESSION_ID: undefined });
  const parent = await metricsSession(t, { sessionId: "parent-session" });
  await parent.emit("session_start");
  return {
    parent,
    agentDir,
    async run(options, act) {
      process.env.PI_SESSION_ID = "parent-session";
      const child = await metricsSession(t, { mode: "print", ...options });
      await child.emit("session_start");
      await act(child);
      delete process.env.PI_SESSION_ID;
      return child;
    },
  };
}

const answerOnce = async (child) => {
  await child.respond();
  await child.emit("session_shutdown");
};

test("a pi -p run reports what it spent to the session that started it, which keeps it once", async (t) => {
  const { parent, run } = await parentSession(t);
  await run({ sessionId: "child-session" }, answerOnce);
  await bashEnds(parent);
  assert.match(parent.screen.view(), /COST \$0\.000 \(\+\$0\.005\)/, "apart from the session's own totals");
  const [saved, ...more] = parent.saved(LINKED);
  assert.equal(more.length, 0);
  assert.deepEqual(
    [saved.childSessionId, saved.status, saved.requests, saved.tokens.input, saved.tokens.output, saved.tokens.cost],
    ["child-session", "complete", 1, 120, 40, 0.005],
  );
  assert.doesNotMatch(JSON.stringify(saved), /not copied/, "identifiers and numbers only");
  await parent.emit("session_start");
  assert.match(parent.screen.view(), /COST \$0\.000 \(\+\$0\.005\)/, "also with the run's own file still there");
  assert.equal(parent.saved(LINKED).length, 1);
});

test("a run that continues a session reports only its own spending, and every further run adds to it", async (t) => {
  const { parent, run } = await parentSession(t);
  const sessionManager = SessionManager.inMemory("/tmp/project", { id: "continued-session" });
  for (const text of ["old", "older"]) {
    sessionManager.appendMessage({ role: "user", content: text, timestamp: 1 });
    sessionManager.appendMessage(reply());
  }
  await run({ sessionManager }, answerOnce);
  await bashEnds(parent, "bash-1");
  assert.match(parent.screen.view(), /COST \$0\.000 \(\+\$0\.005\)/, "not the $0.010 it had cost before");
  await run({ sessionManager }, answerOnce);
  await bashEnds(parent, "bash-2");
  assert.match(parent.screen.view(), /COST \$0\.000 \(\+\$0\.010\)/);
  const runs = parent.saved(LINKED);
  assert.equal(new Set(runs.map((record) => record.runId)).size, 2);
  assert.deepEqual(
    runs.map((record) => [record.childSessionId, record.requests, record.tokens.input]),
    [
      ["continued-session", 1, 120],
      ["continued-session", 1, 120],
    ],
  );
});

for (const continued of [true, false]) {
  const when = continued ? "before the run" : "just before shutdown";
  test(`the report accounts for a child file written ${when}, even across chunks without completed entries`, async (t) => {
    const dir = tempDir(t);
    setEnv(t, { PI_SESSION_ID: "outer" });
    const sessionFile = join(dir, "worker.jsonl");
    const { engine, reply: ask, result, ctx } = openEngine(t, { context: { mode: "print" } });
    const finish = () => {
      const entries = [
        { type: "session", version: 3, id: "worker" },
        { type: "message", message: { role: "user", content: "x".repeat(9 * 1024 * 1024) } },
        replyEntry({ usage }),
      ];
      writeFileSync(sessionFile, entries.map((entry) => JSON.stringify(entry) + "\n").join(""));
      ask([{ type: "toolCall", id: "call", name: "subagent", arguments: {} }]);
      result("call", "subagent", { details: { results: [{ agent: "worker", sessionFile, exitCode: 0 }] } });
      engine.sync(ctx);
    };
    if (continued) finish();
    const reporter = new ParentReporter(engine, dir);
    t.after(() => reporter.release());
    await reporter.start(ctx);
    if (!continued) finish();
    const reading = engine.readChildSessions();
    if (continued) await reading;
    await reporter.end(ctx);
    await reading;
    const parent = new LinkedRuns(dir, "outer");
    parent.read();
    assert.deepEqual(
      parent.agents.map((node) => node.tokens.cost),
      continued ? [] : [usage.cost.total],
    );
  });
}

test("an agent that a run starts through an extension is not reported a second time", async (t) => {
  const { parent, run } = await parentSession(t);
  await run({ sessionId: "child-session" }, async (child) => {
    // Its subagent tool starts a Pi with the run's own environment, and its result carries that Pi's usage.
    const grandchild = await metricsSession(t, { sessionId: "grandchild-session", mode: "json" });
    await grandchild.emit("session_start");
    await answerOnce(grandchild);
    await child.emit("tool_execution_start", { toolCallId: "sub", toolName: "subagent" });
    const result = { content: [], usage };
    await child.emit("tool_execution_end", { toolCallId: "sub", toolName: "subagent", result, isError: false });
    await answerOnce(child);
  });
  await bashEnds(parent);
  assert.deepEqual(
    parent.saved(LINKED).map((record) => record.childSessionId),
    ["child-session"],
  );
});

test("a run shows with what it spent so far while the command that started it still runs", async (t) => {
  const { parent, run } = await parentSession(t);
  await parent.emit("agent_start");
  await parent.emit("tool_execution_start", { toolCallId: "bash", toolName: "bash" });
  await run({ sessionId: "child-session" }, async (child) => {
    await child.respond(reply({ stopReason: "toolUse" }));
    t.mock.method(Date, "now", () => 9e12);
    await child.emit("tool_execution_start", { toolCallId: "child-bash", toolName: "bash" });
  });
  parent.clock.tick(parent.clock.now + 3000);
  assert.match(parent.screen.view(), /COST \$0\.000 \(\+\$0\.005\)/);
});

test("a Pi that no Pi session's shell started reports to nobody", async (t) => {
  const { agentDir } = await parentSession(t);
  const lone = await metricsSession(t, { sessionId: "lone-session", mode: "print" });
  await lone.emit("session_start");
  await answerOnce(lone);
  const folder = join(agentDir, "pi-metrics", "children");
  assert.deepEqual(existsSync(folder) ? readdirSync(folder) : [], []);
});
