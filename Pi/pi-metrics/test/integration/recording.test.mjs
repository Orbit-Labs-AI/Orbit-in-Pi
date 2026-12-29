import assert from "node:assert/strict";
import test from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { agentFolder } from "../support/extension.mjs";
import { metricsSession, plain, reply } from "../support/session.mjs";

const RUN = "orbit.pi-metrics.activity.v3";
const TRACE = "orbit.pi-metrics.trace.v2";
const traces = (session, kind) => session.saved(TRACE).filter((trace) => trace.kind === kind);

test("each request is recorded once, with the clock the user waited on and no text", async (t) => {
  const s = await metricsSession(t);
  await s.emit("session_start");
  const { id, record } = await s.respond();
  assert.deepEqual(record, {
    reply: id,
    run: s.saved(RUN)[0].run,
    ttftMs: 700,
    streamMs: 700,
    decoded: [40 * (6 / 7), 600],
  });
  assert.equal(s.saved(TRACE).length, 0, "a plain reply writes no trace");
  assert.equal(s.clock.timers.size, 0);
  await s.emit("turn_start");
  assert.equal(s.requests.length, 1, "a stored turn is recorded once");
  await s.respond();
  assert.equal(s.requests.length, 2);
  assert.match(await s.command(), /OUT 80/);
  assert.doesNotMatch(JSON.stringify(s.sm.getEntries().filter((entry) => entry.type === "custom")), /not copied/);
});

test("the reply as Pi stored it, not as it streamed, gives a request its usage", async (t) => {
  const s = await metricsSession(t);
  await s.emit("session_start");
  await s.emit("context_with_system", { messages: [] });
  s.clock.tick(500);
  await s.delta("text_delta", "abcd");
  s.clock.tick(1100);
  await s.delta("text_delta", "abcd");
  const stored = reply();
  stored.usage.output = 80;
  await s.finish(reply(), { stored });
  await s.emit("agent_end");
  assert.deepEqual(s.requests[0].decoded, [40, 500]);
  assert.match(await s.command(), /Effective TPS 80\.0 tok\/s/);
});

test("a thinking summary that arrives after its reasoning does not raise the decode rate", async (t) => {
  const s = await metricsSession(t);
  await s.emit("session_start");
  await s.emit("agent_start");
  await s.emit("context_with_system", { messages: [] });
  for (const [time, type, delta] of [
    [500, "thinking_start"],
    [1500, "thinking_delta", ""],
    [10_400, "thinking_delta", "s"],
    [10_500, "thinking_end"],
    [10_500, "text_start"],
    [10_600, "text_delta", "a".repeat(19)],
  ]) {
    s.clock.tick(time);
    await s.delta(type, delta);
  }
  s.clock.tick(12_400);
  const message = reply();
  Object.assign(message.usage, { output: 1200, reasoning: 1000 });
  await s.finish(message);
  await s.emit("agent_end");
  assert.deepEqual(
    s.requests[0].decoded,
    [199.5, 1900],
    "210 tokens after hidden reasoning, of which 95% were outside the first burst",
  );
  assert.match(s.screen.view(), /EFF TPS.*105\.0 tok\/s/);
});

test("an activity keeps its first token through tools and continuations, while each request has its own", async (t) => {
  const s = await metricsSession(t);
  await s.emit("session_start");
  const first = (await s.respond(reply({ stopReason: "toolUse" }))).record;
  s.clock.tick(40_000);
  await s.emit("agent_end");
  await s.emit("agent_start");
  await s.emit("context_with_system", { messages: [] });
  s.clock.tick(45_000);
  await s.delta("thinking_delta", "more thinking");
  s.clock.tick(47_000);
  await s.finish(reply());
  await s.emit("agent_end");
  await s.emit("agent_settled", { aborted: false });
  const second = s.requests[1];
  const activity = s.saved(RUN).at(-1);
  assert.deepEqual([second.run, second.ttftMs], [first.run, 5000]);
  assert.deepEqual(activity, { run: first.run, ttftMs: 700, toolMs: 0, aborted: false });
  assert.match(s.screen.view(), /TTFT 5\.00s/);
  await s.emit("session_start");
  assert.match(s.screen.view(), /TTFT 5\.00s/);
});

test("a print, JSON or RPC session records without drawing anything", async (t) => {
  for (const mode of ["print", "json", "rpc"]) {
    const s = await metricsSession(t, { mode });
    await s.emit("session_start");
    assert.equal(s.screen.footer, undefined, mode);
    await s.respond();
    assert.deepEqual([s.requests.length, s.sm.getEntries().at(-1).customType], [1, RUN], mode);
    await s.command();
    assert.equal(s.notices.length, mode === "rpc" ? 1 : 0, mode);
  }
});

test("provider errors are counted as attempts of their branch, by status alone", async (t) => {
  const s = await metricsSession(t);
  await s.emit("session_start");
  for (const status of [429, 429, 503, 200])
    await s.emit("after_provider_response", { status, headers: { "x-private": "never saved" } });
  assert.deepEqual(
    s.saved(TRACE),
    [429, 429, 503].map((status) => ({ schemaVersion: 2, kind: "provider_http_error", status })),
  );
  assert.match(await s.command(), /0 recorded requests[^]*429 × 2, 503 × 1/);
  s.sm.resetLeaf();
  await s.emit("session_tree");
  assert.doesNotMatch(await s.command(), /provider HTTP errors/);
});

test("a turn that Pi compacts after is recorded once, before the compaction", async (t) => {
  const s = await metricsSession(t);
  await s.emit("session_start");
  await s.emit("agent_start");
  await s.emit("context_with_system", { messages: [] });
  s.clock.tick(500);
  await s.delta("text_delta", "abcd");
  s.clock.tick(1500);
  const id = await s.finish(reply({ stopReason: "toolUse" }));
  await s.emit("session_before_compact");
  assert.equal(s.requests.at(-1).reply, id);
  s.sm.appendCompaction("Earlier work.", id, 245);
  await s.emit("session_compact");
  await s.emit("turn_start");
  assert.equal(s.requests.length, 1);
});

test("the time a user waited for compactions is still in the Overview after a resume, also for one that failed", async (t) => {
  const waited = async (s) => {
    s.screen.terminal.rows = 200;
    await s.command("pane");
    const dashboard = await until(() => s.screen.overlay, "the dashboard");
    const text = plain(dashboard.render(60));
    dashboard.handleInput("q");
    return /Compaction +(\S+)/.exec(text)?.[1];
  };
  const s = await metricsSession(t);
  await s.emit("session_start");
  const { id } = await s.respond();
  await s.emit("session_before_compact");
  s.clock.tick(s.clock.now + 12_000);
  s.sm.appendCompaction("a summary", id, 1000);
  await s.emit("session_compact");
  await s.emit("session_before_compact");
  s.clock.tick(s.clock.now + 5000);
  await s.emit("session_compact_failed");
  assert.equal(await waited(s), "17.0s");
  const resumed = await metricsSession(t, { sessionManager: s.sm });
  await resumed.emit("session_start");
  assert.equal(await waited(resumed), "17.0s");
});

test("a request that failed before it began is recorded with unknown timing and inherits nothing", async (t) => {
  const s = await metricsSession(t);
  await s.emit("session_start");
  const failed = async () => {
    await s.finish(reply({ stopReason: "error" }));
    await s.emit("agent_end");
    return s.requests.at(-1);
  };
  const first = await failed();
  assert.deepEqual([first.ttftMs, first.streamMs, first.decoded], [null, null, null]);
  await s.emit("agent_settled", { aborted: false });
  await s.respond();
  await s.emit("agent_start");
  const later = await failed();
  assert.deepEqual([later.ttftMs, later.streamMs, later.decoded], [null, null, null]);
});

test("an abort stops the sampling at once, and a request that begins aborted starts none", async (t) => {
  const controller = new AbortController();
  const s = await metricsSession(t, { signal: controller.signal });
  await s.emit("session_start");
  await s.emit("context_with_system", { messages: [] });
  s.clock.tick(600);
  await s.delta("text_delta", "abcd");
  assert.equal(s.clock.timers.size, 1);
  controller.abort();
  assert.equal(s.clock.timers.size, 0);
  await s.emit("message_end", { message: reply({ stopReason: "aborted" }) });
  await s.emit("context_with_system", { messages: [] });
  assert.equal(s.clock.timers.size, 0);
});

test("a superseded request contributes the first activity arrival but no phantom reply", async (t) => {
  const s = await metricsSession(t);
  await s.emit("session_start");
  await s.emit("agent_start");
  await s.emit("context_with_system", { messages: [] });
  s.clock.tick(500);
  await s.delta("thinking_delta", "thinking");
  s.clock.tick(1000);
  await s.emit("context_with_system", { messages: [] });
  assert.deepEqual(s.saved(TRACE), []);
  s.clock.tick(2000);
  await s.finish(reply());
  await s.emit("agent_end");
  await s.emit("agent_settled", { aborted: false });
  const activity = s.saved(RUN).at(-1);
  assert.deepEqual([s.requests.length, s.requests[0].ttftMs, activity.ttftMs], [1, null, 500]);
});

test("a fork before a prompt keeps the reply before it, also behind the empty start marker of an old release", async (t) => {
  const s = await metricsSession(t);
  await s.emit("session_start");
  await s.respond();
  const count = s.sm.getEntryCount();
  await s.emit("agent_start");
  assert.equal(s.sm.getEntryCount(), count, "nothing is saved before Pi stored the prompt");
  s.sm.appendCustomEntry("orbit.pi-metrics.run.v2", {
    state: "running",
    ttftMs: null,
    toolWallMs: 0,
    runId: "old",
    requestCount: 0,
    messageEntryIds: [],
  });
  await s.emit("session_start");
  assert.match(await s.command(), /1 recorded requests · 1 activities/);
  assert.match(s.screen.view(), /TTFT 700ms/);
  assert.doesNotMatch(s.screen.view(), /incomplete/);
});

test("a reply one goes back to in the session tree keeps its times and its scripts, and is no broken activity", async (t) => {
  const s = await metricsSession(t);
  await s.emit("session_start");
  const first = await s.respond();
  await s.respond();
  s.sm.branch(first.id);
  await s.emit("session_tree");
  assert.match(s.screen.view(), /TTFT 700ms obs {2}↯ EFF TPS 57\.1 tok\/s {2}/, "neither lost nor called incomplete");
  assert.match(await s.command(), /1 recorded requests · 1 activities/);

  const script = { toolCallId: "cm", toolName: "codemode" };
  await s.emit("agent_start");
  await s.emit("context_with_system", { messages: [] });
  await s.finish(reply({ stopReason: "toolUse" }));
  await s.emit("tool_execution_start", { ...script, args: { code: "1" } });
  s.clock.tick(s.clock.now + 4000);
  await s.emit("tool_execution_end", { ...script, result: {}, isError: false });
  const result = s.sm.appendMessage({ ...script, role: "toolResult", content: [], timestamp: 1, isError: false });
  await s.emit("turn_start");
  s.sm.branch(result);
  await s.emit("session_tree");
  assert.match(await s.command(), /2 recorded requests/, "the way from the first reply to this one");
  await s.command("pane");
  const dashboard = await until(() => s.screen.overlay, "the dashboard");
  dashboard.handleInput("6");
  assert.match(plain(dashboard.render(100)), /Script 1 +4\.00s/);
});

test("a hard stop during a script leaves all earlier requests and no running clock", async (t) => {
  const s = await metricsSession(t);
  await s.emit("session_start");
  await s.respond(reply({ stopReason: "toolUse" }));
  await s.emit("context_with_system", { messages: [] });
  s.clock.tick(s.clock.now + 200);
  await s.delta("toolcall_delta", "not stored");
  await s.finish(reply({ stopReason: "toolUse" }));
  await s.emit("tool_execution_start", { toolCallId: "later", toolName: "codemode", args: { code: "private script" } });
  assert.equal(s.saved(RUN).length, 0);
  const before = JSON.stringify(s.sm.getEntries());
  assert.doesNotMatch(before, /not stored|private script/);
  await s.emit("session_start");
  s.clock.tick(s.clock.now + 90_000);
  assert.equal(s.clock.timers.size, 0);
  assert.match(s.screen.view(), /TTFT 700ms obs · incomplete[^]*EFF TPS 57\.1 tok\/s/);
  assert.match(await s.command(), /1 recorded requests · 1 activities/);
  assert.equal(JSON.stringify(s.sm.getEntries()), before);
});

test("a shutdown during a tool preserves a reply Pi has already stored", async (t) => {
  const s = await metricsSession(t);
  await s.emit("session_start");
  await s.emit("agent_start");
  await s.emit("context_with_system", { messages: [] });
  s.clock.tick(500);
  await s.delta("toolcall_delta", '{"path":"fixture"}');
  s.clock.tick(1100);
  await s.delta("toolcall_delta", "x".repeat(18));
  await s.finish(reply({ stopReason: "toolUse" }));
  await s.emit("tool_execution_start", { toolCallId: "pending", toolName: "read" });
  assert.match(s.screen.view(), /EFF TPS 40\.0 tok\/s · so far/);
  s.clock.tick(2000);
  await s.emit("session_shutdown");
  assert.deepEqual(s.saved(RUN), [{ run: s.requests[0].run, ttftMs: 500, toolMs: 900, aborted: null }]);
  assert.deepEqual(s.requests[0].decoded, [20, 500]);
  assert.equal(s.saved(TRACE).length, 0);
  const before = JSON.stringify(s.sm.getEntries());
  await s.emit("session_start");
  assert.match(s.screen.view(), /TTFT 500ms obs · incomplete/);
  assert.doesNotMatch(s.screen.view(), /OBS TPS|so far|pending/);
  assert.match(await s.command(), /Effective TPS 40\.0/);
  assert.equal(JSON.stringify(s.sm.getEntries()), before, "reading history writes nothing");
});

test("a session stays small: one record for each request, only a summary for each activity", async (t) => {
  const s = await metricsSession(t);
  await s.emit("session_start");
  for (let activity = 0; activity < 20; activity++) {
    await s.respond(reply({ stopReason: "toolUse" }));
    for (const toolCallId of ["a", "b", "c"]) {
      await s.emit("tool_execution_start", { toolCallId, toolName: "read", args: { path: "fixture.txt" } });
      await s.emit("tool_execution_end", { toolCallId, toolName: "read", result: { content: [] }, isError: false });
    }
    await s.respond();
  }
  const own = s.sm.getEntries().filter((entry) => entry.customType?.startsWith("orbit.pi-metrics"));
  assert.deepEqual([s.requests.length, own.length], [40, 40 + 20]);
  for (const entry of own) assert.ok(Buffer.byteLength(JSON.stringify(entry)) < 500);
});

test("with recording.samples on, every sample is saved once, in order and in chunks", async (t) => {
  agentFolder(t, { config: { schema: 1, recording: { samples: true } } });
  const s = await metricsSession(t);
  await s.emit("session_start");
  await s.emit("agent_start");
  await s.emit("context_with_system", { messages: [] });
  for (let i = 1; i <= 1500; i++) {
    s.clock.tick(i * 250);
    if (i > 80) await s.delta("thinking_delta", "abcd");
  }
  await s.finish(reply({ stopReason: "toolUse" }));
  assert.equal(s.requests.length, 0, "Pi has not stored the turn yet");
  const chunks = traces(s, "samples");
  const samples = chunks.flatMap((chunk) => chunk.samples);
  assert.equal(samples.length, 1501);
  assert.ok(chunks.every((chunk, i) => chunk.chunkIndex === i && chunk.firstSampleIndex === i * 128));
  assert.ok(samples.every((sample, i) => sample.elapsedMs === i * 250));
  assert.ok(samples.slice(0, 81).every((sample) => sample.tps === null));
  s.clock.tick(900_000);
  await s.emit("turn_start");
  const [record] = s.requests;
  assert.ok(chunks.every(({ requestId }) => requestId === record.requestId));
  assert.equal(record.ttftMs + record.streamMs, 375_000, "slow tools do not count as response time");
});

test("a sample that cannot be saved is reported once, stops sampling and does not lose the request", async (t) => {
  agentFolder(t, { config: { schema: 1, recording: { samples: true } } });
  const s = await metricsSession(t);
  await s.emit("session_start");
  await s.emit("agent_start");
  await s.emit("context_with_system", { messages: [] });
  s.failSaving(true);
  for (let i = 1; i <= 128; i++) s.clock.tick(i * 250);
  assert.deepEqual([s.clock.timers.size, s.notices.length], [0, 1]);
  s.failSaving(false);
  await s.finish(reply());
  await s.emit("agent_end");
  assert.equal(s.requests.length, 1);
  assert.equal(s.saved(TRACE).length, 0);
  assert.match(s.screen.view(), /could not be saved/);
});

test("a record that cannot be saved is an error Pi reports, never a silent gap", async (t) => {
  const s = await metricsSession(t);
  await s.emit("session_start");
  s.failSaving(true);
  await assert.rejects(s.respond(), /could not save/);
  assert.match(s.notices.at(-1).message, /could not save/);
  assert.match(s.screen.view(), /could not be saved/);
  assert.equal(s.requests.length, 0);
});

test("an activity whose summary could not be saved still ends: the next prompt begins a new one", async (t) => {
  const s = await metricsSession(t);
  await s.emit("session_start");
  const first = (await s.respond(reply({ stopReason: "toolUse" }))).record;
  s.failSaving((type) => type === RUN);
  await s.emit("agent_end");
  await assert.rejects(s.emit("agent_settled", { aborted: false }));
  s.failSaving(false);
  const second = (await s.respond()).record;
  assert.notEqual(second.run, first.run);
});
