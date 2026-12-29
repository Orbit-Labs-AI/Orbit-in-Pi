import assert from "node:assert/strict";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { SwarmObservations } from "../../src/metrics/swarm-observations.ts";
import { addressees } from "../../src/swarm/mentions.ts";
import { SwarmReader } from "../../src/swarm/reader.ts";
import { SwarmWatch } from "../../src/swarm/watch.ts";
import { TelemetryReader } from "../../src/telemetry/reader.ts";
import {
  AgyData,
  answer,
  callOf,
  CANCELED,
  GENERATING,
  mail,
  modelError,
  ownTool,
  RUNNING,
  speaks,
} from "../support/agy-data.mjs";

const SLEEPS = { phase: "RUNNING", wake_mode: "mentions" };
const worker = (conversation_id, extra = {}) => ({ conversation_id, role: "worker", phase: "RUNNING", ...extra });

/** A Swarm in AGY's data folder. */
function swarm(t, members = {}, title = "Plan review") {
  const dir = tempDir(t);
  const data = new AgyData(dir);
  const folder = data.swarmFolder("coord");
  const write = (next) => data.swarm("coord", { coordinator: worker("coord", SLEEPS), ...next }, { title });
  write(members);
  const reader = new TelemetryReader(dir);
  t.after(() => reader.dispose());
  const age = (minutes) => data.age("coord", minutes);
  const read = () => reader.readSwarmStatus("coord");
  return { dir, data, folder, write, age, read, board: join(folder, "board.jsonl") };
}

const states = ({ members }) => members.map(({ name, state }) => `${name}: ${state}`);

test("without its steps a member's state is what the roster says of it", (t) => {
  const { read } = swarm(t, {
    busy: worker("1"),
    listening: worker("2", { phase: "running", wake_mode: "mentions" }),
    idle: worker("3", { wake_mode: "anything" }),
    flagged: worker("4", { killed: true }),
    dead: worker("5", { phase: "KILLED" }),
    over: worker("6", { phase: "STOPPED" }),
    unnamed: { phase: "RUNNING" },
  });
  assert.deepEqual(states(read()), [
    "coordinator: waiting",
    "busy: working",
    "listening: waiting",
    "idle: waiting",
    "flagged: ended",
    "dead: ended",
    "over: ended",
  ]);
  assert.deepEqual(
    [...read().tally],
    [
      ["waiting", 3],
      ["working", 1],
      ["ended", 3],
    ],
  );
  assert.equal(new SwarmReader(tempDir(t)).read("coord"), undefined);
});

const WAIT = callOf("swarm_wait", { since: 1 });
/** An agent that has reported and sleeps until the board calls it. */
const parked = () => [
  speaks("", [callOf("post_message", { text: "Done." }), WAIT]),
  ownTool(callOf("post_message")),
  ownTool(WAIT),
];

test("a member's own steps say what it does, whatever its wake mode is", (t) => {
  const gone = { killed: true, phase: "KILLED" };
  const { data, read } = swarm(t, {
    parked: worker("parked", { wake_mode: "working" }),
    woken: worker("woken", SLEEPS),
    writing: worker("writing", SLEEPS),
    building: worker("building", SLEEPS),
    timed: worker("timed", SLEEPS),
    serving: worker("serving", SLEEPS),
    finished: worker("finished", gone),
    "cut off": worker("cut", gone),
  });
  const build = callOf("run_command", { CommandLine: "make" });
  const serve = callOf("run_command", { CommandLine: "serve", IsDaemon: true });
  data.write("parked", mail("Your brief"), ...parked());
  data.write("woken", ...parked(), mail("[Message] sender=coord"));
  data.write("writing", mail("Your brief"), speaks("", [], { status: GENERATING }));
  data.write(
    "building",
    speaks("", [build]),
    ownTool(build, { status: RUNNING }),
    speaks("It runs in the background."),
  );
  data.write(
    "timed",
    speaks("", [callOf("schedule")]),
    ownTool(callOf("schedule"), { status: RUNNING }),
    speaks("Later."),
  );
  data.write("serving", speaks("", [serve]), ownTool(serve, { status: RUNNING }), speaks("The server is up."));
  data.write("finished", ...parked());
  data.write("cut", speaks("", [build]), ownTool(build, { status: CANCELED }), speaks("", [], { status: GENERATING }));
  assert.deepEqual(states(read()), [
    "coordinator: waiting",
    "parked: waiting",
    "woken: working",
    "writing: working",
    "building: working",
    "timed: waiting",
    "serving: waiting",
    "finished: done",
    "cut off: stopped",
  ]);
});

test("a member needs approval once Pi has not answered at once, and has failed once AGY tries no more", (t) => {
  const { data, read } = swarm(t, { asks: worker("asks"), broken: worker("broken"), retried: worker("retried") });
  const push = callOf("run_command", { CommandLine: "git push" });
  const seconds = (count) => Date.now() - count * 1000;
  const asking = (since) => data.write("asks", { ...ownTool(push, { status: 9, since }), idx: 1 });
  data.write("asks", speaks("", [push]));
  data.write("broken", mail("Go"), modelError("No capacity.", seconds(60)));
  data.write("retried", mail("Go"), modelError("No capacity.", seconds(2)));
  asking(seconds(0));
  assert.deepEqual(states(read()).slice(1), ["asks: working", "broken: failed", "retried: working"]);
  asking(seconds(5));
  assert.equal(states(read())[1], "asks: asking");
});

test("a Swarm works while somebody can still wake the others, and for two minutes after its last sign", (t) => {
  const { data, read, write, age } = swarm(t, { a: worker("a", SLEEPS), b: worker("b", SLEEPS) });
  assert.equal(read().isWorking(), true, "between two messages everybody waits");
  age(3);
  assert.equal(read().isWorking(), false, "nobody is left to wake them");
  data.write("b", mail("[Message] sender=coord"));
  age(3);
  assert.equal(read().isWorking(), true, "one of them was woken");
  data.write("b", ...parked());
  data.write("coord", speaks("", [], { status: GENERATING }));
  age(3);
  assert.equal(read().isWorking(), true, "the coordinator can wake them");
  write({ a: worker("a", { killed: true }), b: worker("b", { killed: true }) });
  assert.equal(read().isWorking(), true, "the coordinator is writing its summary");
  data.write("coord", { ...speaks("All done."), idx: 0 });
  assert.equal(read().isWorking(), false, "without workers there is no need to wait two more minutes");
});

test("a roster alone cannot hold a session after the workers have gone", (t) => {
  const { read } = swarm(t, { coordinator: worker("coord"), a: worker("a", { killed: true }) });
  assert.equal(read().isWorking(), false);
});

test("a monitor or a narrator holds no Swarm, and does not count among those who do the work", (t) => {
  const watching = { wake_mode: "anything" };
  const { read, write } = swarm(t, { monitor: worker("m", watching) });
  assert.deepEqual([read().isWorking(), read().hands.length], [false, 0]);
  const ended = worker("a", { killed: true });
  write({ a: ended, monitor: worker("m"), "narrator-2": worker("n"), critic: worker("c", { role: "narrator" }) });
  assert.deepEqual([read().isWorking(), read().hands.length], [false, 1]);
  assert.deepEqual(
    read().members.map(({ role }) => role),
    ["coordinator", "worker", "monitor", "narrator", "narrator"],
  );
});

test("names, roles, models and messages of AGY's reach the screen as plain text and without secrets", (t) => {
  const escape = "\u001b]0;pwned\u0007";
  const named = worker("1", { role: `${escape}Worker`, model: `${escape}model` });
  const { data, read } = swarm(t, { [`${escape}worker`]: named }, `${escape}Plan review`);
  data.post("coord", { agent: `${escape}worker`, text: `${escape}key: AIza${"x".repeat(30)}\n\tend` });
  const { title, members, posts } = read();
  assert.equal(title, "Plan review");
  assert.deepEqual([members[1].name, members[1].role, members[1].model], ["worker", "worker", "model"]);
  assert.deepEqual([posts[0].author, posts[0].text], ["worker", "key: [REDACTED_KEY]\n\tend"]);
});

test("a roster larger than a settings file may be is still read", (t) => {
  const { read } = swarm(t, { w: worker("1", { prompt: "x".repeat(400_000) }) });
  assert.equal(read().members.length, 2);
});

test("a board is read as it grows, each message once, and anew when AGY replaces it", (t) => {
  const { board, read } = swarm(t);
  const numbers = () => read().posts.map(({ seq, text }) => `${seq} ${text}`);
  assert.deepEqual(numbers(), []);
  writeFileSync(board, '{"seq":1,"text":"one"}\n{"seq":2,"text":"zwei ü"}\n');
  assert.deepEqual(numbers(), ["1 one", "2 zwei ü"]);
  const third = Buffer.from('{"seq":3,"text":"三"}\n');
  appendFileSync(board, third.subarray(0, -5));
  assert.equal(numbers().length, 2, "a line that is still being written, in the middle of a character");
  appendFileSync(board, third.subarray(-5));
  appendFileSync(board, '{"seq":4,"text":"no end yet"}');
  assert.deepEqual(numbers().slice(2), ["3 三", "4 no end yet"]);
  appendFileSync(board, "\n");
  assert.equal(numbers().length, 4);
  writeFileSync(board, '{"seq":1,"text":"anew"}\n');
  assert.deepEqual(numbers(), ["1 anew"]);
});

test("a message is for those AGY wakes with it", () => {
  const names = ["coordinator", "scale", "scale-2", "scale-x", "测试"];
  const cases = {
    "@Scale: done": ["scale", "scale-2"],
    "@scale-2 and @scale-x, see mail@scale.example": ["scale-2", "scale-x"],
    "ask @测试。then @nobody": ["测试"],
    "@ALL @#parser stop": ["all", "#parser"],
    "@scaled @coordinator_ x@coordinator": [],
    "@coordinator (@coordinator) twice": ["coordinator"],
  };
  for (const [text, wanted] of Object.entries(cases)) assert.deepEqual(addressees(text, names), wanted, text);
});

test("a brief is for the worker it names first, and tells its task where no plan does", (t) => {
  const { data, read } = swarm(t);
  const members = { "adoption-2": worker("3"), adoption: worker("1"), history: worker("2") };
  data.swarm("coord", members, { plan: { history: "Find the races" } });
  data.post(
    "coord",
    {
      agent: "coordinator",
      kind: "brief",
      text: "@adoption: Count the users.\nPost to @coordinator, never @all; ask @history.",
    },
    { agent: "coordinator", kind: "brief", text: "@adoption-2：检查遗漏项。" },
    { agent: "adoption", text: "@coordinator @history Counted by @adoption." },
  );
  const status = read();
  assert.deepEqual(
    status.posts.map((post) => status.recipientsOf(post)),
    [["adoption"], ["adoption-2"], ["coordinator", "history", "adoption-2"]],
  );
  assert.deepEqual(
    status.workers.map(({ task }) => task),
    ["检查遗漏项。", "Count the users.", "Find the races"],
  );
});

test("a watch looks at once, at every change and in between, until it is stopped", async (t) => {
  const { folder, write } = swarm(t);
  let looks = 0;
  const start = (everyMs) => {
    const watch = new SwarmWatch({ folder, onLook: () => looks++, everyMs });
    t.after(() => watch.stop());
    watch.start();
    return watch;
  };
  const idle = start(60_000);
  assert.equal(looks, 1);
  // macOS can miss a change made while the watch only begins, and a burst of them counts once it is over.
  for (let change = 0; looks < 2 && change < 10; change++) {
    write({ w: worker(String(change)) });
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  assert.ok(looks > 1, "it has seen a change");
  idle.stop();
  const regular = start(10);
  const irregular = looks;
  await until(() => looks > irregular + 3, "the regular looks");
  regular.stop();
  const before = looks;
  write({});
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(looks, before);
});

test("each step of a worker is reported to Pi Metrics once, on the account that ran it", (t) => {
  const { dir, read } = swarm(t, {
    "worker alpha": { conversation_id: "w1", phase: "RUNNING", model: "gemini-4-neon" },
  });
  const data = new AgyData(dir);
  data.write("coord", answer({ input: 9999 }));
  data.write(
    "w1",
    answer({
      slug: "gemini-4-neon",
      input: 2000,
      output: 400,
      reasoning: 120,
      cacheRead: 8000,
      ttftMs: 1200,
      streamMs: 600,
    }),
  );
  const reader = new TelemetryReader(dir);
  t.after(() => reader.dispose());
  const observations = new SwarmObservations();
  const collect = () => observations.collect(read(), reader, "antigravity-2", { sessionId: "pi-1", anchorId: "leaf" });
  const [seen, ...others] = collect();
  assert.deepEqual(others, [], "the coordinator's own steps belong to Pi's replies");
  assert.ok(Math.abs(seen.costUsd - (2000 * 3 + 400 * 15 + 8000 * 0.15) / 1e6) < 1e-9);
  const { costUsd: _cost, ...facts } = seen;
  assert.deepEqual(facts, {
    version: 2,
    source: "antigravity-swarm",
    agentId: "worker-alpha",
    requestId: "w1:0",
    sessionId: "pi-1",
    anchorId: "leaf",
    toolCallId: null,
    sequence: 1,
    state: "complete",
    provider: "antigravity-2",
    model: "gemini-4-neon",
    timingBasis: "external_request_start",
    elapsedMs: 1800,
    ttftMs: 1200,
    responseMs: 1800,
    outputTokens: 400,
    reasoningTokens: 120,
    stopReason: "stop",
    mode: "swarm",
    parentAgentId: "coordinator",
    childSessionId: "w1",
    childSessionFile: null,
    inputTokens: 2000,
    cacheReadTokens: 8000,
    cacheWriteTokens: 0,
    cacheWrite1hTokens: null,
    imageOutputTokens: null,
    contextTokens: 10_400,
    contextWindow: 1_048_576,
  });
  assert.deepEqual(collect(), []);
});
