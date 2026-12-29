import assert from "node:assert/strict";
import test from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { SwarmWatch } from "../../src/swarm/watch.ts";
import { ASKING, callOf, GENERATING, ownTool, RUNNING, speaks, subagent } from "../support/agy-data.mjs";
import { callsOwnTool, says } from "../support/agy.mjs";
import { PiWithAgy } from "../support/pi.mjs";
import { DONE, withSwarm } from "../support/swarm.mjs";

const AGY_OWN = { settings: { acp: { profile: "orchestration" } } };
const read = callOf("read_file", { Path: "/work/queue.ts" });
const looks = (id) => callsOwnTool(id, "completed", { name: "read_file", rawInput: { Path: `/work/${id}.ts` } });

/** The chat in short: `who -> whom: text`, and what somebody did. */
const chat = (pi) =>
  pi.events.map(({ kind, from, to, text, calls = [], name }) =>
    kind === "agent_message"
      ? `${from.name} -> ${to.join()}${text ? `: ${text}` : ""}`
      : `${from?.name}: ${name ?? calls.map((call) => call.about).join(", ")}`,
  );

test("a subagent's task and answer stand in the chat, and above the editor it is seen at work", async (t) => {
  const invoke = callsOwnTool("i", "completed", {
    name: "invoke_subagent",
    rawInput: { Role: "Reviewer", Prompt: "Check the queue." },
  });
  const refused = callsOwnTool("j", "failed", { name: "invoke_subagent", rawInput: { Role: "Second" } });
  const updates = [says("I ask somebody."), invoke, refused, says(" It is fine.", { delayMs: 3_000 })];
  const pi = await PiWithAgy.start(t, { scenario: { prompts: [{ updates }] }, ...AGY_OWN });
  const asked = pi.ask("is the queue right?");
  await pi.wrote("I ask somebody.");
  const conversation = pi.binding().orchSessionId;
  pi.data().write(conversation, subagent("child", { role: "Reviewer", prompt: "Check the queue." }));
  pi.data().write(
    "child",
    ownTool(read),
    ownTool(callOf("run_command", { CommandLine: "npm test" }), { status: RUNNING }),
  );
  await until(
    () => /Reviewer run_command \$ npm test/.test(pi.widget.join()),
    () => pi.widget.join("\n"),
  );
  assert.deepEqual(chat(pi), ["AGY -> Reviewer: Check the queue."], "while the reply is still being written");
  pi.data().write(
    "child",
    { ...ownTool(callOf("run_command", { CommandLine: "npm test" })), idx: 1 },
    speaks("No race.", []),
  );
  await until(() => chat(pi).length > 1, "its answer");
  await asked;
  const [task, words, head] = ["AGY -> Reviewer: Check the queue.", "Reviewer -> AGY: No race.", "AGY -> you"];
  assert.deepEqual(chat(pi), [task, words, head, "AGY: invoke_subagent"], "and the one that could not be started");
  const [, answer] = pi.events;
  assert.deepEqual([answer.state, answer.calls.length, answer.from.role], ["done", 2, "subagent"]);
  assert.deepEqual(pi.widget, []);
});

test("the coordinator dismisses both workers before it sums up, then the chat, activity and status all say three done", async (t) => {
  const { pi, conversation, members } = await withSwarm(t);
  const data = pi.data();
  const workers = ["worker-1", "worker-2"];
  const dismiss = workers.map((name) => callOf("swarm", { action: "kill", name }));
  for (const [i, agent] of workers.entries()) {
    data.write(`w${i + 1}`, speaks("Checked."));
    data.post(conversation, { agent, text: "@coordinator Checked." });
  }
  const idx = data.write(
    conversation,
    speaks("", dismiss),
    ...dismiss.map((call) => ownTool(call)),
    speaks("", [], { status: GENERATING }),
  );
  members({ ...DONE, "worker-2": { ...DONE["worker-1"], conversation_id: "w2" } });
  const card = () => pi.events.find(({ kind }) => kind === "swarm_activity");
  await until(() => card() || pi.widget.join().includes("2 done"), "the workers to finish");
  assert.equal(card(), undefined, "the coordinator is still writing");
  data.write(conversation, { ...speaks("Both checked."), idx });
  await until(card, "the final card");
  assert.deepEqual(
    card().swarmMembers.map(({ phase }) => phase),
    ["done", "done", "done"],
  );
  for (const command of ["/agy activity", "/agy swarm status"]) {
    await pi.ask(command);
    assert.match(pi.ui.notices.at(-1).message, /3 done/, command);
  }
});

test("when AGY crashes, the last call of a busy worker stays with the unfinished work in the chat", async (t) => {
  const { pi, conversation } = await withSwarm(t);
  pi.data().post(conversation, { agent: "worker-1", text: "Building." });
  await until(() => chat(pi).includes("worker-1 -> : Building."), "the worker's message");
  pi.data().write("w1", ownTool(callOf("run_command", { CommandLine: "make" }), { status: RUNNING }));
  const { pid } = pi.agy.processes.find(({ profile }) => profile === "orchestration");
  process.kill(pid, "SIGKILL");
  await until(() => !pi.binding().activeSwarmConvId, "the Swarm to end after its process");
  assert.equal(pi.events.at(-1).isCutOff, true);
  assert.deepEqual(pi.events.at(-2).calls, [{ name: "run_command", about: "$ make", state: "running" }]);
  await pi.restart();
  assert.equal(pi.events.filter(({ isCutOff }) => isCutOff).length, 1);
});

test("a failed attempt to start a subagent leaves no polling for it between turns", async (t) => {
  const starts = t.mock.method(SwarmWatch.prototype, "start");
  const stops = t.mock.method(SwarmWatch.prototype, "stop");
  const refused = callsOwnTool("j", "failed", { name: "invoke_subagent", rawInput: { Role: "Reviewer" } });
  const pi = await PiWithAgy.start(t, {
    scenario: { prompts: [{ updates: [refused, says("I could not start a reviewer.")] }] },
    ...AGY_OWN,
  });
  await pi.ask("check the queue");
  assert.equal(pi.events.at(-1).status, "failed");
  assert.deepEqual(
    stops.mock.calls.map(({ this: watch }) => watch),
    starts.mock.calls.map(({ this: watch }) => watch),
  );
});

test("without agents a reply needs no line of its own, and its routine calls share one that names AGY", async (t) => {
  const edit = callsOwnTool("e", "completed", {
    name: "edit_file",
    content: [{ type: "diff", path: "/work/d.ts", newText: "x" }],
  });
  const failed = callsOwnTool("f", "failed", { name: "read_file", rawInput: { Path: "/work/f.ts" } });
  const pi = await PiWithAgy.start(t, {
    scenario: { prompts: [{ updates: [looks("a"), looks("b"), edit, looks("c"), failed, says("Done.")] }] },
    piSettings: { compaction: { enabled: false, keepRecentTokens: 1 } },
    ...AGY_OWN,
  });
  await pi.ask("go");
  assert.deepEqual(chat(pi), ["AGY: a.ts, b.ts", "AGY: edit_file", "AGY: read_file", "AGY: read_file"]);
  const { details } = await pi.session.compact();
  assert.deepEqual(details.modifiedFiles, ["/work/d.ts"]);
  assert.deepEqual(
    details.readFiles,
    ["a", "b", "c", "f"].map((name) => `/work/${name}.ts`),
    "a summary still knows them",
  );
});

test("calls AGY hands on for an agent are told once from its records, or as those of an unidentified one", async (t) => {
  const [known, unknown] = ["a", "b"].map((letter) => `${letter.repeat(8)}-aaaa-aaaa-aaaa-${"a".repeat(12)}`);
  const made = [known, unknown].map((id) =>
    callsOwnTool(`${id}:call_1`, "completed", { name: "run_command", rawInput: { CommandLine: `echo ${id[0]}` } }),
  );
  const members = { parser: { conversation_id: known, role: "worker", phase: "RUNNING" } };
  const pi = await PiWithAgy.start(t, {
    scenario: { prompts: [{ swarm: members, updates: [...made, says("Done.")] }] },
  });
  await pi.ask("/swarm go");
  assert.deepEqual(chat(pi), ["coordinator -> you", "unidentified agent: run_command"]);
});

test("what the user says to a working Swarm is marked as said to its coordinator", async (t) => {
  const updates = [callsOwnTool("s", "completed", { name: "swarm", rawInput: { action: "create" } }), says("Working.")];
  const members = { parser: { conversation_id: "p", role: "worker", phase: "RUNNING" } };
  const pi = await PiWithAgy.start(t, {
    scenario: { prompts: [{ match: "/swarm", swarm: members, updates, hold: true }, { updates: [says("Yes.")] }] },
  });
  const run = pi.ask("/swarm go");
  await pi.wrote("Working.");
  await pi.say("only the parser");
  await run;
  const steer = pi.session.messages.find(({ customType }) => customType === "antigravity-steer");
  assert.equal(steer.details.to, "coordinator");
});

test("who leaves the session finds what the agents were doing then and what they did meanwhile, each once", async (t) => {
  const { pi, conversation } = await withSwarm(t);
  const file = pi.session.sessionFile;
  const post = (agent, text) => pi.data().post(conversation, { agent, text });
  post("worker-1", "Started.");
  await until(() => chat(pi).includes("worker-1 -> : Started."), "the first message");
  pi.data().write("w1", ownTool(read));
  await pi.runtime.newSession();
  assert.deepEqual(pi.events, []);
  pi.data().write("w1", ownTool(callOf("read_file", { Path: "/work/lexer.ts" })));
  post("worker-1", "Finished.");
  await pi.runtime.switchSession(file);
  await until(
    () => chat(pi).includes("worker-1 -> : Finished."),
    () => chat(pi).join("\n"),
  );
  assert.deepEqual(chat(pi).slice(-3), ["worker-1 -> : Started.", "worker-1: queue.ts", "worker-1 -> : Finished."]);
  assert.deepEqual(
    pi.events.at(-1).calls.map(({ about }) => about),
    ["lexer.ts"],
  );
});

test("the row below the input field leads to a Swarm: while it works, who needs approval, and once more after it", async (t) => {
  const { pi, members } = await withSwarm(t);
  await until(
    () => /◐ Audit/.test(pi.tray),
    () => `the Swarm: ${pi.tray}`,
  );
  const push = callOf("run_command", { CommandLine: "git push" });
  pi.data().write("w1", ownTool(push, { status: ASKING, since: Date.now() - 5_000 }));
  await until(
    () => /! worker-1 needs approval/.test(pi.tray),
    () => pi.tray,
  );
  members(DONE);
  await until(
    () => /■ Audit/.test(pi.tray),
    () => `cut off in the middle of its work: ${pi.tray}`,
  );
  await pi.ask("something else");
  assert.equal(pi.tray, "", "the user goes on");
});

test("/agy activity without a terminal prints the agents and their messages, and refuses a name nobody has", async (t) => {
  const { pi, conversation } = await withSwarm(t, { mode: "rpc" });
  pi.data().post(conversation, { agent: "worker-1", text: "@coordinator Found it." });
  await pi.ask("/agy activity");
  await pi.noticed("#1 worker-1 → coordinator\n@coordinator Found it.");
  pi.data().post(
    conversation,
    { agent: "coordinator", text: "Open note." },
    { agent: "coordinator", text: "@all Stop." },
  );
  await pi.ask("/agy activity @worker-1");
  const { message } = pi.ui.notices.at(-1);
  assert.match(message, /Found it\.[^]*@all Stop\./);
  assert.doesNotMatch(message, /Open note\./);
  await pi.ask("/agy activity #2");
  assert.equal(pi.ui.notices.at(-1).message, "#2 coordinator → the board\nOpen note.");
  await pi.ask("/agy activity @nobody");
  await pi.noticed("There is no @nobody here, only @coordinator, @worker-1 and the messages up to #3.");
});
