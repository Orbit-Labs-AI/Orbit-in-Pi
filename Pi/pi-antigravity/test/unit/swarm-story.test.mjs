import assert from "node:assert/strict";
import test from "node:test";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { SwarmStory } from "../../src/runtime/swarm-story.ts";
import { TelemetryReader } from "../../src/telemetry/reader.ts";
import {
  AgyData,
  callOf,
  mail,
  modelError,
  ownTool,
  GENERATING,
  RUNNING,
  speaks,
  subagent,
} from "../support/agy-data.mjs";

const START = Date.now() - 600_000;
const at = (seconds) => START + seconds * 1000;
const worker = (conversation_id, extra = {}) => ({
  conversation_id,
  role: "worker",
  phase: "RUNNING",
  wake_mode: "mentions",
  model: "gemini-4-neon",
  ...extra,
});

/** A Swarm whose story goes into a session that began with the user's prompt. */
function told(t) {
  const dir = tempDir(t);
  const [data, reader] = [new AgyData(dir), new TelemetryReader(dir)];
  t.after(() => reader.dispose());
  const entries = [{ type: "message", timestamp: new Date(START).toISOString() }];
  const open = () => {
    const write = (event) =>
      entries.push({ type: "custom", customType: "antigravity-event", data: event, timestamp: "" });
    const textOf = (id, step) => reader.readStepText(id, step);
    return new SwarmStory({ stepsOf: (id) => reader.readAgentSteps(id), textOf, write }, entries);
  };
  let story = open();
  /** What was written by the last look: `calls | who -> whom (state): text`. */
  const written = (from) =>
    entries.slice(from).map(({ data: event }) => {
      if (event.kind === "swarm_activity") return `over${event.isCutOff ? ", cut off" : ""}: ${event.messages}`;
      const calls = (event.calls ?? []).map(
        ({ name, about, state }) => `${name} ${about ?? ""}${state === "done" ? "" : ` ${state}`}`,
      );
      const state = event.state ? ` (${event.state})` : "";
      const said = event.kind === "agent_message" ? ` -> ${event.to}${state}: ${event.text}` : state;
      return [...(calls.length ? [calls.join(", ")] : []), `${event.from.name}${said}`].join(" | ");
    });
  const tell = (options) => {
    const from = entries.length;
    story.tell(reader.readTeam("root"), options);
    return written(from);
  };
  const end = (isCutOff = false) => {
    const from = entries.length;
    story.end(reader.readTeam("root"), isCutOff);
    return written(from);
  };
  /** The user says something else, and later opens the session again. */
  const resume = (saidAt = 0) => {
    entries.push({ type: "message", timestamp: new Date(at(saidAt)).toISOString() });
    story = open();
  };
  return { data, entries, tell, end, resume };
}

const read = callOf("read_file", { Path: "/work/queue.ts" });
const post = callOf("post_message", { text: "…" });
const wait = callOf("swarm_wait");
const brief = { agent: "coordinator", kind: "brief", text: "@history Look." };

test("a message is told once, together with what its author did before it", (t) => {
  const { data, entries, tell, resume } = told(t);
  data.swarm("root", { history: worker("w") });
  data.post("root", { ...brief, at: at(1) }, { agent: "history", text: "@coordinator Found.", at: at(9) });
  data.write("w", mail("Go", at(1)), speaks("", [read], { at: at(2) }), ownTool(read, { at: at(3) }));
  data.write("w", speaks("", [post, wait], { at: at(8) }), ownTool(post, { at: at(9) }), ownTool(wait, { at: at(9) }));
  assert.deepEqual(tell(), [
    "coordinator -> history: @history Look.",
    "read_file queue.ts | history -> coordinator: @coordinator Found.",
  ]);
  const { from, team, seq, calls } = entries.at(-1).data;
  assert.deepEqual([from.role, from.model, from.task, team, seq], ["worker", "gemini-4-neon", "Look.", "root", 2]);
  assert.equal(calls[0].path, "/work/queue.ts");
  assert.deepEqual(tell(), []);
  resume();
  assert.deepEqual(tell(), []);
  data.post("root", { agent: "coordinator", text: "All done.", at: at(20) });
  assert.deepEqual(tell(), ["coordinator -> : All done."]);
});

test("a burst from ten agents reaches the chat in board order, each message only once", (t) => {
  const { data, tell, end, resume } = told(t);
  const posts = Array.from({ length: 10 }, (_, i) => ({ agent: `worker-${i}`, seq: i + 1, text: `结果 ${i}` }));
  data.swarm("root", Object.fromEntries(posts.map(({ agent }) => [agent, worker(agent)])));
  data.post("root", posts[3], ...posts);
  assert.deepEqual(
    tell(),
    posts.map(({ agent, text }) => `${agent} -> : ${text}`),
  );
  assert.deepEqual(end(), ["over: 10"]);
  resume();
  assert.deepEqual(tell(), []);
});

test("a Swarm the session knows is told in full however late, one it never heard of only from now on", (t) => {
  const known = told(t);
  known.data.swarm("root", { history: worker("w") });
  known.data.post("root", { ...brief, at: at(1) });
  known.tell();
  known.data.write("w", ownTool(read, { at: at(3) }));
  known.data.post("root", { agent: "history", text: "Found.", at: at(9) });
  known.resume(60);
  assert.deepEqual(known.tell(), ["read_file queue.ts | history -> : Found."]);
  const old = told(t);
  old.data.swarm("root", { history: worker("w") });
  old.data.post("root", { ...brief, at: at(-500) });
  old.data.write("w", ownTool(read, { at: at(-500) }), modelError("No capacity.", at(5)));
  assert.deepEqual(old.tell(), ["history (failed)"]);
  assert.deepEqual(old.tell(), [], "and a failure once");
});

test("a server that runs on hides nothing its agent does after it, and the last look tells of work in progress", (t) => {
  const { data, tell } = told(t);
  data.swarm("root", { history: worker("w") });
  const serve = callOf("run_command", { CommandLine: "npm run dev" });
  const build = callOf("run_command", { CommandLine: "npm run build" });
  data.write("w", ownTool(serve, { at: at(2), status: RUNNING }), ownTool(read, { at: at(3) }));
  data.write("w", ownTool(build, { at: at(8), status: RUNNING }));
  data.post("root", { agent: "history", text: "Building.", at: at(9) });
  assert.deepEqual(tell(), ["run_command $ npm run dev running, read_file queue.ts | history -> : Building."]);
  assert.deepEqual(tell(), []);
  assert.deepEqual(tell({ isLast: true }), ["run_command $ npm run build running | history"]);
});

test("leaving the session while a subagent writes does not save a fragment in place of the answer", (t) => {
  const { data, tell, resume } = told(t);
  data.write("root", subagent("child", { role: "Reviewer", prompt: "Check it.", at: at(1) }));
  data.write("child", ownTool(read, { at: at(2) }), speaks("No", [], { status: GENERATING, at: at(3) }));
  const before = tell({ isLast: true });
  resume();
  data.write("child", { ...speaks("No problems.", [], { at: at(3) }), idx: 1 });
  assert.deepEqual(
    [...before, ...tell()],
    ["AGY -> Reviewer: Check it.", "read_file queue.ts | Reviewer", "Reviewer -> AGY (done): No problems."],
  );
});

test("a subagent gets its task and answers the agent that started it, also when that is one itself", (t) => {
  const { data, tell } = told(t);
  data.write("root", subagent("child", { role: "Reviewer", prompt: "Check it.\nAll of it.", at: at(1) }));
  data.write(
    "child",
    ownTool(read, { at: at(3) }),
    subagent("grandchild", { role: "Reader", prompt: "Read.", at: at(4) }),
  );
  data.write("grandchild", speaks("I have read it.", [], { at: at(6) }));
  data.write("child", speaks("It is fine.", [], { at: at(9) }));
  assert.deepEqual(tell(), [
    "AGY -> Reviewer: Check it.\nAll of it.",
    "read_file queue.ts | Reviewer -> Reader: Read.",
    "Reader -> Reviewer (done): I have read it.",
    "Reviewer -> AGY (done): It is fine.",
  ]);
});

test("the end of a Swarm is told once, and says when AGY ended before its workers did", (t) => {
  const { data, tell, end, resume } = told(t);
  data.swarm("root", { history: worker("w") });
  data.post("root", { ...brief, at: at(1) });
  assert.deepEqual(end(), [], "nothing was told of it");
  tell();
  data.write("w", speaks("", [read], { at: at(2) }), ownTool(read, { at: at(3), status: RUNNING }));
  assert.deepEqual(end(true), ["over, cut off: 1"]);
  resume(60);
  assert.deepEqual([...tell(), ...end(true)], []);
  data.post("root", { agent: "coordinator", text: "@history Once more.", at: at(90) });
  assert.deepEqual([...tell(), ...end()], ["coordinator -> history: @history Once more.", "over: 2"]);
});
