import assert from "node:assert/strict";
import test from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { answer } from "../support/agy-data.mjs";
import { callsOwnTool } from "../support/agy.mjs";
import { PiWithAgy } from "../support/pi.mjs";
import { DONE, prompts, withSwarm } from "../support/swarm.mjs";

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

test("a Swarm in which nobody works any more lets go of the session, although AGY calls its worker running", async (t) => {
  const { pi, conversation, fallAsleep } = await withSwarm(t);
  fallAsleep();
  await pi.ask("a task of its own");
  assert.equal(prompts(pi).at(-1).profile, "strict");
  await until(() => !pi.widget.length, "the end of its line above the editor");
  const { activeSwarmConvId, lastSwarmConvId } = pi.binding();
  assert.deepEqual([activeSwarmConvId, lastSwarmConvId], [undefined, conversation]);
});

for (const model of ["antigravity-1/gemini-4-neon", "other/other-model"])
  test(`a Swarm ends with the Pi it ran in, which the next one knows at once, also with ${model}`, async (t) => {
    const { pi, conversation } = await withSwarm(t);
    await pi.use(model);
    assert.equal(pi.binding().activeSwarmConvId, conversation);
    await pi.restart();
    assert.equal(pi.binding().activeSwarmConvId, undefined);
    assert.deepEqual(pi.widget, []);
    await pi.ask("/agy swarm status");
    assert.match(pi.ui.text, /worker-1 \[worker\]: stopped/);
    await pi.use("antigravity-1/gemini-4-neon");
    await pi.ask("a task of its own");
    assert.equal(prompts(pi).at(-1).profile, "strict");
  });

test("what workers used is counted when they finish while another session is on the screen", async (t) => {
  const { pi, members } = await withSwarm(t);
  const observed = pi.metrics();
  const file = pi.session.sessionFile;
  await pi.runtime.newSession();
  pi.data().write("w1", answer({ slug: "gemini-4-neon", input: 700 }));
  members(DONE);
  await pi.runtime.switchSession(file);
  assert.deepEqual(
    observed.map(({ agentId, inputTokens, sessionId }) => [agentId, inputTokens, sessionId]),
    [["worker-1", 700, pi.sessionId]],
  );
  assert.equal(pi.binding().activeSwarmConvId, undefined);
});

test("a Swarm shows above the editor while it works, with a hint where its board would be, and leaves its card", async (t) => {
  const { pi, members } = await withSwarm(t);
  await pi.noticed("AGY started a Swarm. In the Rex terminal its board opens beside Pi");
  await until(() => /Audit.*1 working · 1 waiting/.test(pi.widget.join()), "the Swarm above the editor");
  members(DONE);
  await until(() => !pi.widget.length, "the end of the Swarm");
  const [head, card] = pi.events;
  assert.deepEqual([head.from.name, head.to, head.text], ["coordinator", ["you"], undefined], "whose reply it was");
  assert.deepEqual([card.name, card.from.name, pi.events.length], ["swarm", "coordinator", 2]);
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

test("a run that ends leaves a Swarm above the editor, and clears anything else", async (t) => {
  const plan = { sessionUpdate: "plan", entries: [{ content: "Do it", status: "in_progress" }] };
  const pi = await PiWithAgy.start(t, {
    scenario: { prompts: [{ updates: [plan, callsOwnTool("r", "in_progress")], hold: true }] },
  });
  const run = pi.ask("go");
  await until(() => pi.widget.length === 2, "plan and tool");
  assert.deepEqual(pi.widget, ["☑ Plan 0/1 · ▶ Do it", "… AGY run_command"]);
  await pi.session.abort();
  await run;
  assert.deepEqual(pi.widget, []);
});
