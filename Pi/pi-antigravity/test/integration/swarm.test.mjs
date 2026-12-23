import assert from "node:assert/strict";
import test from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { answer } from "../support/agy-data.mjs";
import { callsOwnTool, says, toolUpdate } from "../support/agy.mjs";
import { PiWithAgy } from "../support/pi.mjs";

const WORKING = { "worker-1": { conversation_id: "w1", role: "worker", phase: "RUNNING", model: "gemini-4-neon" } };
const DONE = { "worker-1": { ...WORKING["worker-1"], phase: "STOPPED" } };
const swarmCall = callsOwnTool("s1", "completed", { name: "swarm", rawInput: { action: "create", title: "Audit" } });

/** A session with a Swarm that works; `after` is what its coordinator says once the turn has ended. */
async function withSwarm(t, { after, ...options } = {}) {
  const updates = [swarmCall, says("Team started.")];
  const start = { match: "/swarm", swarm: WORKING, updates, ...(after ? { after } : {}) };
  const pi = await PiWithAgy.start(t, { scenario: { prompts: [start] }, ...options });
  await pi.ask("first question");
  await pi.ask("/swarm audit the code");
  const conversation = pi.binding().orchSessionId;
  return { pi, conversation, members: (members) => pi.data().swarm(conversation, members) };
}

const prompts = (pi) => pi.agy.requests().filter(({ method }) => method === "session/prompt");

test("while a Swarm works what the user says goes to its coordinator, and after that to the codemode-only conversation again", async (t) => {
  const { pi, conversation, members } = await withSwarm(t);
  await pi.ask("how far is it?");
  assert.deepEqual([prompts(pi).at(-1).profile, prompts(pi).at(-1).params.sessionId], ["orchestration", conversation]);
  assert.equal(pi.binding().activeSwarmConvId, conversation);
  members(DONE);
  await pi.ask("thanks");
  assert.equal(prompts(pi).at(-1).profile, "strict");
  assert.match(pi.agy.prompts.at(-1), /audit the code[^]*Team started\.[^]*thanks$/, "it hears what it missed");
  const { activeSwarmConvId, lastSwarmConvId } = pi.binding();
  assert.deepEqual([activeSwarmConvId, lastSwarmConvId], [undefined, conversation], "its board can still be opened");
});

test("a Swarm shows above the editor while it works, with a hint where its board would be, and leaves its card", async (t) => {
  const { pi, members } = await withSwarm(t);
  await pi.noticed("AGY started a Swarm. In the Rex terminal its board opens beside Pi");
  await until(() => /🐝 Audit 2\/2 working/.test(pi.widget.join()), "the Swarm above the editor");
  members(DONE);
  await until(() => !pi.widget.length, "the end of the Swarm");
  assert.deepEqual(
    pi.events.map(({ kind, name }) => [kind, name]),
    [["tool_call", "swarm"]],
  );
});

test("each step of a worker reaches Pi Metrics once, the coordinator's own are in Pi's replies", async (t) => {
  const { pi, members } = await withSwarm(t);
  const observed = pi.metrics();
  pi.data().write("w1", answer({ slug: "gemini-4-neon", input: 700 }));
  await until(() => observed.length, "the worker's step");
  members(DONE);
  await until(() => !pi.binding().activeSwarmConvId, "the end of the Swarm");
  assert.deepEqual(
    observed.map(({ mode, agentId, inputTokens, sessionId }) => [mode, agentId, inputTokens, sessionId]),
    [["swarm", "worker-1", 700, pi.sessionId]],
  );
});

const REPORT = [
  says("All workers ", { delayMs: 30 }),
  callsOwnTool("b", "pending", { name: "read_board", title: "Read the board" }),
  toolUpdate("b", "completed"),
  says("finished: 3 files."),
];
const reports = (pi) => pi.conversation.filter((line) => line.startsWith("antigravity-background"));

test("what AGY says between turns becomes one message of its session, and is never sent back to it", async (t) => {
  const { pi } = await withSwarm(t, { after: REPORT });
  await until(() => reports(pi).length, "the report");
  assert.deepEqual(reports(pi), [
    "antigravity-background: [Antigravity background reply]\nAll workers finished: 3 files.\n✓ Read the board",
  ]);
  const { details } = pi.session.messages.at(-1);
  assert.deepEqual(details.tools, [{ name: "read_board", status: "completed", title: "Read the board" }]);
  await pi.ask("test it");
  assert.equal(pi.agy.prompts.at(-1), "test it");
  await pi.use("other/other-model");
  let heard;
  pi.others.appendResponses([(context) => ((heard = JSON.stringify(context.messages)), pi.text("ok"))]);
  await pi.ask("what happened?");
  assert.match(heard, /All workers finished/, "another model reads it");
});

test("a report for a session that is not on the screen waits until the user comes back to it", async (t) => {
  const { pi, conversation } = await withSwarm(t, { after: [says("The report.", { delayMs: 400 })] });
  const file = pi.session.sessionFile;
  await pi.runtime.newSession();
  assert.equal(
    pi.agy.requests("session/close").some(({ sessionId }) => sessionId === conversation),
    false,
    "its workers report there",
  );
  pi.data().write(conversation, answer({ input: 800 }));
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.deepEqual(reports(pi), []);
  await pi.runtime.switchSession(file);
  assert.equal(reports(pi).length, 1);
  assert.equal(pi.session.messages.at(-1).details.usage.input, 800);
});

test("a running Swarm's report arrives after a compaction too, and the summary starts AGY's other conversation", async (t) => {
  const { pi, conversation } = await withSwarm(t, {
    after: [says("The report.", { delayMs: 500 })],
    piSettings: { compaction: { enabled: false, keepRecentTokens: 1 } },
  });
  await pi.session.compact();
  assert.equal(pi.binding().orchSessionId, conversation);
  assert.equal(pi.binding().strictSessionId, undefined);
  await until(() => reports(pi).length, "the report");
  await pi.ask("and now?");
  assert.match(pi.agy.prompts.at(-1), /pi compaction summary[^]*and now\?$/, "the coordinator gets the history anew");
});

test("a run that ends leaves a Swarm above the editor, and clears anything else", async (t) => {
  const plan = { sessionUpdate: "plan", entries: [{ content: "Do it", status: "in_progress" }] };
  const pi = await PiWithAgy.start(t, {
    scenario: { prompts: [{ updates: [plan, callsOwnTool("r", "in_progress")], hold: true }] },
  });
  const run = pi.ask("go");
  await until(() => pi.widget.length === 2, "plan and tool");
  assert.deepEqual(pi.widget, ["📋 Plan 0/1 · ▶ Do it", "⚙ AGY native: run_command…"]);
  await pi.session.abort();
  await run;
  assert.deepEqual(pi.widget, []);
});
