import assert from "node:assert/strict";
import { chmodSync, readdirSync, readFileSync, renameSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createEventBus } from "@earendil-works/pi-coding-agent";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import {
  AGENT_EVENT as V1,
  AGENT_EVENT_V2 as V2,
  CAPABILITIES,
  CAPABILITIES_REQUEST,
  QUOTA_EVENT,
} from "../../src/kit/metrics/contract.ts";
import { readObservation } from "../../src/kit/metrics/observation.ts";
import { ChildConversations, childModeFor } from "../../src/metrics/children.ts";
import { PendingUsageStore } from "../../src/metrics/pending-usage.ts";
import { PiMetrics } from "../../src/metrics/pi-metrics.ts";
import { UsageReports } from "../../src/metrics/usage-reports.ts";
import { TelemetryReader } from "../../src/telemetry/reader.ts";
import { AgyData, answer, prompt, RUNNING, subagent } from "../support/agy-data.mjs";

const announce = (bus, observations, contract = "orbit.pi-metrics.capabilities.v1") =>
  bus.emit(CAPABILITIES, { contract, observations });

/** The bus of Pi, and everything sent over it. */
function wiretap(...channels) {
  const [bus, heard] = [createEventBus(), []];
  for (const channel of channels) bus.on(channel, (payload) => void heard.push([channel, payload]));
  return { bus, heard };
}

/** AGY's data folder with conversations of these steps, and a reader for it. */
function agyData(t, conversations = {}) {
  const dir = tempDir(t);
  const data = new AgyData(dir);
  for (const [id, steps] of Object.entries(conversations)) data.write(id, ...steps);
  const reader = new TelemetryReader(dir);
  t.after(() => reader.dispose());
  return { data, reader };
}

function recorded(t, ...ids) {
  const { usage, observed } = reports(t, { on: () => ({ id: "pi-1", leaf: "leaf" }) });
  usage.outOfTurn("pi-1", "conv", steps(t, ids.length), "antigravity-1");
  return observed.map((report, index) => ({ ...report, requestId: ids[index] }));
}

test("Pi Metrics gets observations in the newest form it takes, which it says itself", (t) => {
  const [report] = recorded(t, "conv:1");
  const { bus, heard } = wiretap(V1, V2, CAPABILITIES_REQUEST);
  const metrics = new PiMetrics(bus);
  assert.deepEqual(heard, [[CAPABILITIES_REQUEST, { requester: "@orbit-labs-ai/pi-antigravity" }]]);
  metrics.observe(report);
  announce(bus, [V2], "orbit.pi-metrics.capabilities.v9");
  announce(bus, undefined);
  metrics.observe(report);
  const channels = [V1, V2];
  announce(bus, channels);
  channels.pop();
  metrics.observe(report);
  assert.deepEqual(
    heard.slice(1).map(([channel]) => channel),
    [V1, V1, V2],
  );
  const first = heard[1][1];
  assert.deepEqual(readObservation(first), first, "the first channel gets a complete report");
  assert.deepEqual([first.version, first.requestId, "mode" in first], [1, "conv:1", false]);
  assert.equal(heard.at(-1)[1], report);
});

test("an answer that comes while Pi Metrics is asked counts from the first observation on", (t) => {
  const [report] = recorded(t, "conv:1");
  const { bus, heard } = wiretap(V2);
  bus.on(CAPABILITIES_REQUEST, () => announce(bus, [V2]));
  new PiMetrics(bus).observe(report);
  assert.equal(heard.length, 1);
});

test("the quota of an account goes only to a Pi Metrics that takes it", () => {
  const { bus, heard } = wiretap(QUOTA_EVENT);
  const metrics = new PiMetrics(bus);
  metrics.reportQuota({ version: 1 });
  assert.equal(heard.length, 0);
  announce(bus, [V2, QUOTA_EVENT]);
  metrics.reportQuota({ version: 1 });
  assert.deepEqual(heard, [[QUOTA_EVENT, { version: 1 }]]);
});

// The shape of a live /teamwork run: main -> coordinator -> orchestrator -> two members.
const TEAMWORK = {
  "main-conv": [prompt(), answer({ input: 900 }), subagent("lead-conv", { role: "Teamwork Coordinator" })],
  "lead-conv": [answer({ input: 300 }), subagent("orch-conv", { role: "Project Orchestrator" })],
  "orch-conv": [
    answer({ input: 200 }),
    subagent("m1-conv", { role: "Team Member One" }),
    subagent("m2-conv", { role: "Team Member Two" }),
  ],
  "m1-conv": [answer({ input: 70 })],
  "m2-conv": [answer({ input: 60 })],
};
const TARGET = { sessionId: "pi-1", anchorId: "leaf-1" };
const root = (command) => ({ piSessionId: "pi-1", accountId: "antigravity-2", mode: childModeFor(command) });

test("every step of the agents a turn started is reported once, with its agent, its parent and its account", (t) => {
  const { data, reader } = agyData(t, TEAMWORK);
  const children = new ChildConversations(() => reader);
  children.setRoot("main-conv", root("/teamwork"));
  assert.deepEqual(
    children
      .collect("main-conv", TARGET)
      .map((seen) => [seen.agentId, seen.parentAgentId, seen.childSessionId, seen.requestId, seen.inputTokens]),
    [
      ["Teamwork-Coordinator@lead-con", null, "lead-conv", "lead-conv:0", 300],
      ["Project-Orchestrator@orch-con", "Teamwork-Coordinator@lead-con", "orch-conv", "orch-conv:0", 200],
      ["Team-Member-One@m1-conv", "Project-Orchestrator@orch-con", "m1-conv", "m1-conv:0", 70],
      ["Team-Member-Two@m2-conv", "Project-Orchestrator@orch-con", "m2-conv", "m2-conv:0", 60],
    ],
    "the steps of the conversation itself are billed by its replies",
  );
  assert.deepEqual(children.collect("main-conv", TARGET), []);
  children.setRoot("main-conv", root(undefined));
  data.write("m1-conv", answer({ input: 5 }));
  const [later] = children.collect("main-conv", TARGET);
  assert.deepEqual(
    [later.requestId, later.mode, later.source, later.provider],
    ["m1-conv:1", "teamwork", "antigravity-teamwork", "antigravity-2"],
    "an agent keeps the mode of the turn that started it",
  );
});

test("the commands that start agents have a mode of their own in Pi Metrics", () => {
  assert.deepEqual(["/boost", "/teamwork", "/goal", "/schedule", undefined, "/plan"].map(childModeFor), [
    "boost",
    "teamwork",
    "workflow",
    "workflow",
    "subagent",
    "subagent",
  ]);
});

/** What is reported while a session is on the screen: `{ id, leaf }`, or none. */
function reports(t, { on, reader, dir = tempDir(t), ...options }) {
  const observed = [];
  const session = {
    is: (id) => on()?.id === id,
    get leaf() {
      return on()?.leaf;
    },
  };
  const none = { readNewSteps: () => [], readChildren: () => [] };
  const usage = new UsageReports({
    session,
    readerFor: () => reader ?? none,
    observe: (observation) => observed.push(observation),
    pendingDir: dir,
    ...options,
  });
  t.after(() => usage.dispose());
  return { usage, observed, dir, ids: () => observed.map(({ requestId }) => requestId) };
}

const context = (...saved) => ({
  sessionManager: {
    getEntries: () => saved.map((data) => ({ type: "custom", customType: V2, data })),
  },
});
const steps = (t, count) =>
  agyData(t, { c: Array.from({ length: count }, () => answer()) }).reader.readNewSteps("c", -1);

test("usage waits for its session to be on the screen, and is anchored at its last entry", (t) => {
  let shown;
  const { usage, observed } = reports(t, { on: () => shown });
  usage.outOfTurn("pi-1#once-3", "agy-1", steps(t, 1), "antigravity-1");
  shown = { id: "pi-2", leaf: "other" };
  usage.flush("pi-2", context());
  assert.deepEqual(observed, []);
  shown = { id: "pi-1", leaf: "leaf-7" };
  usage.flush("pi-1", context());
  assert.deepEqual(
    observed.map((seen) => [seen.sessionId, seen.anchorId, seen.agentId, seen.mode]),
    [["pi-1", "leaf-7", "out-of-turn", "background"]],
  );
  assert.equal(Object.keys(observed[0]).length, 30, "the second form of the contract has exactly these fields");
});

test("usage that waits survives a restart and is sent once, without what Pi Metrics has already", (t) => {
  const before = reports(t, { on: () => undefined });
  before.usage.outOfTurn("pi-1", "agy-1", steps(t, 3), "antigravity-1");
  before.usage.dispose();
  const after = reports(t, { on: () => ({ id: "pi-1", leaf: "leaf-9" }), dir: before.dir });
  const [saved] = recorded(t, "agy-1:0");
  after.usage.flush("pi-1", context(saved, { requestId: "agy-1:1" }));
  after.usage.flush("pi-1", context());
  assert.deepEqual(after.ids(), ["agy-1:1", "agy-1:2"]);
  assert.deepEqual(readdirSync(before.dir), [], "nothing stays on disk once it was sent");
});

test("a broken record or one for another session cannot replace valid usage on restart", (t) => {
  const before = reports(t, { on: () => undefined });
  before.usage.outOfTurn("pi-1", "agy-1", steps(t, 2), "antigravity-1");
  before.usage.dispose();
  const file = join(before.dir, readdirSync(before.dir)[0]);
  const lines = readFileSync(file, "utf8");
  const [first, second] = lines.trim().split("\n").map(JSON.parse);
  const invalid = [{ ...first, outputTokens: -1 }, { ...second, sessionId: "pi-2" }, { requestId: "extra" }];
  writeFileSync(file, lines + invalid.map((event) => JSON.stringify(event) + "\n").join(""));
  const after = reports(t, { on: () => ({ id: "pi-1", leaf: "end" }), dir: before.dir });
  after.usage.flush("pi-1", context());
  assert.deepEqual(
    after.observed,
    [first, second].map((event) => ({ ...event, anchorId: "end" })),
  );
});

test("what waits is bounded, keeps the newest steps, and is dropped after two weeks", (t) => {
  const before = reports(t, { on: () => undefined, maxWaiting: 2 });
  for (const step of steps(t, 5)) before.usage.outOfTurn("pi-1", "agy-1", [step], "antigravity-1");
  before.usage.dispose();
  const [file] = readdirSync(before.dir).map((name) => join(before.dir, name));
  assert.ok(readFileSync(file, "utf8").trim().split("\n").length <= 4, "never more than twice the bound");
  const shown = () => ({ id: "pi-1", leaf: "leaf" });
  const after = reports(t, { on: shown, dir: before.dir, maxWaiting: 2 });
  after.usage.flush("pi-1", context());
  assert.deepEqual(after.ids(), ["agy-1:3", "agy-1:4"]);

  before.usage.outOfTurn("pi-1", "agy-1", steps(t, 1), "antigravity-1");
  const old = new Date(Date.now() - 15 * 24 * 3_600_000);
  utimesSync(file, old, old);
  const late = reports(t, { on: shown, dir: before.dir });
  late.usage.flush("pi-1", context());
  assert.deepEqual([late.ids(), readdirSync(before.dir)], [[], []]);
});

test("two Pi windows that keep usage for one session lose none of it", (t) => {
  const dir = tempDir(t);
  const [writer, reader] = [new PendingUsageStore(100, dir), new PendingUsageStore(100, dir)];
  const [first, second, third] = recorded(t, "r1", "r2", "r3");
  writer.append("pi-1", [first, second]);
  assert.deepEqual(reader.take("pi-1"), [first, second]);
  assert.deepEqual(reader.take("pi-1"), []);
  writer.append("pi-1", [third]);
  assert.deepEqual(reader.take("pi-1"), [third]);
  assert.deepEqual(readdirSync(dir), []);
});

test("usage that cannot be read when it is taken, or that a Pi took and then crashed, is taken the next time", (t) => {
  const dir = tempDir(t);
  const pending = new PendingUsageStore(100, dir);
  const [first, second] = recorded(t, "r1", "r2");
  pending.append("pi-1", [first]);
  const [name] = readdirSync(dir);
  chmodSync(join(dir, name), 0);
  assert.deepEqual(pending.take("pi-1"), []);
  const [taken] = readdirSync(dir);
  chmodSync(join(dir, taken), 0o600);
  renameSync(join(dir, taken), join(dir, `${name}.2147483646.0a.taking`));
  writeFileSync(join(dir, `${name}.${process.ppid}.0b.taking`), "", { mode: 0o600 });
  pending.append("pi-1", [second]);
  assert.deepEqual(
    pending
      .take("pi-1")
      .map(({ requestId }) => requestId)
      .sort(),
    ["r1", "r2"],
  );
  assert.equal(readdirSync(dir).length, 1, "another Pi reads its own");
});

test("agents are watched until they have done nothing for a while, and at the end of a print run looked at once more", (t) => {
  const { data, reader } = agyData(t, {
    root: [prompt(), answer({ input: 900 }), subagent("agent-conv", { role: "Boost Agent", status: RUNNING })],
  });
  const { usage, ids } = reports(t, { on: () => ({ id: "pi-1", leaf: "leaf" }), reader, watchMs: 3_600_000 });
  usage.turnBound("pi-1", "root", "/boost", "antigravity-1");
  usage.turnSettled("root");
  assert.deepEqual(ids(), [], "AGY has not named the agent's conversation yet");
  data.write("root", { ...subagent("agent-conv", { role: "Boost Agent" }), idx: 2 });
  usage.turnSettled("root");
  data.write("agent-conv", answer({ input: 70 }));
  usage.sweep();
  data.write("agent-conv", answer({ input: 30 }));
  usage.sweep();
  usage.sweep();
  assert.deepEqual(ids(), ["agent-conv:0", "agent-conv:1"]);
});
