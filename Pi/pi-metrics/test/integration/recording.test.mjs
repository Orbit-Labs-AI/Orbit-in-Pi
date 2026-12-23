import assert from "node:assert/strict";
import test from "node:test";
import { agentFolder } from "../support/extension.mjs";
import { metricsSession, reply } from "../support/session.mjs";

const RUN = "orbit.pi-metrics.run.v2";
const TRACE = "orbit.pi-metrics.trace.v2";
const traces = (session, kind) => session.saved(TRACE).filter((trace) => trace.kind === kind);

test("each request is recorded once, with the clock the user waited on and no text", async (t) => {
  const s = await metricsSession(t);
  await s.emit("session_start");
  const { id, record } = await s.respond();
  assert.deepEqual([record.ttftMs, record.responseMs, record.streamMs, record.messageEntryId], [700, 1400, 700, id]);
  assert.equal(record.outputTps, 40 / 0.7);
  assert.equal(record.sessionTotals.input, 120);
  assert.equal(record.context.tokens, 245);
  assert.ok(record.sampleCount > 0);
  assert.deepEqual(
    [record.sampleChunks, record.samples.length, record.samplesComplete],
    [0, 0, true],
    "samples are counted, not kept",
  );
  assert.equal(s.saved(TRACE).length, 0, "a plain reply writes no trace");
  assert.equal(s.clock.timers.size, 0);
  await s.emit("turn_start");
  assert.equal(s.requests.length, 1, "a stored turn is recorded once");
  await s.respond();
  assert.equal(s.requests.length, 2);
  assert.equal(s.requests[1].sessionTotals.output, 80);
  assert.doesNotMatch(JSON.stringify(s.sm.getEntries().filter((entry) => entry.type === "custom")), /not copied/);
});

test("the reply as Pi stored it, not as it streamed, gives a request its usage", async (t) => {
  const s = await metricsSession(t);
  await s.emit("session_start");
  await s.emit("context_with_system", { messages: [] });
  s.clock.tick(500);
  await s.delta("text_delta", "abcd");
  s.clock.tick(1000);
  const stored = reply();
  stored.usage.output = 80;
  await s.finish(reply(), { stored });
  await s.emit("agent_end");
  assert.deepEqual([s.requests[0].usage.output, s.requests[0].outputTps], [80, 160]);
});

test("a thinking summary that arrives after its reasoning does not raise the decode rate", async (t) => {
  const s = await metricsSession(t);
  await s.emit("session_start");
  await s.emit("agent_start");
  await s.emit("context_with_system", { messages: [] });
  for (const [time, type, delta] of [
    [500, "thinking_start"],
    [1500, "thinking_delta", ""],
    [10_400, "thinking_delta", "summary"],
    [10_500, "thinking_end"],
    [10_500, "text_start"],
    [10_600, "text_delta", "answer"],
  ]) {
    s.clock.tick(time);
    await s.delta(type, delta);
  }
  s.clock.tick(12_400);
  const message = reply();
  Object.assign(message.usage, { output: 1200, reasoning: 1000 });
  await s.finish(message);
  await s.emit("agent_end");
  assert.equal(s.requests[0].hiddenReasoningTokens, 990);
  assert.equal(s.requests[0].outputTps, 105, "(1200 - 990) tokens in 2 s, not 1200 in 2");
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
  assert.deepEqual([second.runId, second.requestIndex, second.ttftMs], [first.runId, 2, 5000]);
  assert.deepEqual(
    [
      activity.ttftMs,
      activity.loops,
      activity.state,
      activity.elapsedMs,
      activity.coveredStreamMs,
      activity.measuredRequestMs,
    ],
    [700, 2, "settled", 47_000, 2700, 8400],
  );
  assert.equal(activity.effectiveTps, 80 / 2.7);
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
  assert.equal(s.requests.at(-1).messageEntryId, id);
  s.sm.appendCompaction("Earlier work.", id, 245);
  await s.emit("session_compact");
  await s.emit("turn_start");
  assert.equal(s.requests.length, 1);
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
  assert.deepEqual([first.ttftMs, first.responseMs, first.timingBasis], [null, null, "unavailable"]);
  await s.emit("agent_settled", { aborted: false });
  await s.respond();
  await s.emit("agent_start");
  const later = await failed();
  assert.deepEqual(
    [later.sampleCount, later.sampleChunks, later.samplesComplete, later.responseMs],
    [0, 0, true, null],
  );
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

test("a request that a new one replaced keeps its partial timing and leaves the activity incomplete", async (t) => {
  const s = await metricsSession(t);
  await s.emit("session_start");
  await s.emit("agent_start");
  await s.emit("context_with_system", { messages: [] });
  s.clock.tick(500);
  await s.delta("thinking_delta", "thinking");
  s.clock.tick(1000);
  await s.emit("context_with_system", { messages: [] });
  const [partial] = traces(s, "request_interrupted");
  assert.deepEqual(
    [partial.reason, partial.measurement.ttftMs, partial.measurement.responseMs],
    ["superseded-context", 500, 1000],
  );
  s.clock.tick(2000);
  await s.finish(reply());
  await s.emit("agent_end");
  await s.emit("agent_settled", { aborted: false });
  const activity = s.saved(RUN).at(-1);
  assert.deepEqual(
    [activity.pendingRequests, activity.effectiveTps, activity.recordingComplete, activity.ttftMs],
    [1, null, false, 500],
  );
});

test("a fork before a prompt keeps the reply before it, also behind the empty start marker of an old release", async (t) => {
  const s = await metricsSession(t);
  await s.emit("session_start");
  await s.respond();
  const count = s.sm.getEntryCount();
  await s.emit("agent_start");
  assert.equal(s.sm.getEntryCount(), count, "nothing is saved before Pi stored the prompt");
  s.sm.appendCustomEntry(RUN, { ...s.saved(RUN)[0], runId: "old", requestCount: 0, pendingRequests: 0 });
  await s.emit("session_start");
  assert.match(await s.command(), /1 recorded requests · 1 activities/);
  assert.match(s.screen.view(), /TTFT 700ms/);
  assert.doesNotMatch(s.screen.view(), /incomplete/);
});

test("a reply cut off without a shutdown comes back as incomplete history, not as a running clock", async (t) => {
  const s = await metricsSession(t);
  await s.emit("session_start");
  await s.emit("agent_start");
  await s.emit("context_with_system", { messages: [] });
  s.clock.tick(500);
  await s.delta("thinking_delta", "not stored");
  assert.deepEqual(
    s.sm.getEntries().map((entry) => entry.customType),
    [RUN],
    "only the start is saved while it streams",
  );
  assert.doesNotMatch(JSON.stringify(s.sm.getEntries()), /not stored/);
  await s.emit("session_start");
  s.clock.tick(90_000);
  assert.equal(s.clock.timers.size, 0);
  assert.match(s.screen.view(), /TTFT — obs · incomplete/);
  assert.doesNotMatch(s.screen.view(), /…/);
});

test("a shutdown in the middle of a tool leaves an interrupted activity without a final rate", async (t) => {
  const s = await metricsSession(t);
  await s.emit("session_start");
  await s.emit("agent_start");
  await s.emit("context_with_system", { messages: [] });
  s.clock.tick(500);
  await s.delta("toolcall_delta", '{"path":"fixture"}');
  s.clock.tick(1000);
  await s.finish(reply({ stopReason: "toolUse" }));
  await s.emit("tool_execution_start", { toolCallId: "pending", toolName: "read" });
  assert.match(s.screen.view(), /EFF TPS 80\.0 tok\/s · so far/);
  s.clock.tick(2000);
  await s.emit("session_shutdown");
  const interrupted = s.saved(RUN).at(-1);
  assert.deepEqual(
    [interrupted.state, interrupted.recordingComplete, interrupted.effectiveTps],
    ["interrupted", false, null],
  );
  assert.equal(s.requests.length, 0, "a turn Pi never finished leaves no final record");
  assert.equal(traces(s, "response_checkpoint").length, 1, "but a provisional one");
  const before = JSON.stringify(s.sm.getEntries());
  await s.emit("session_start");
  assert.match(s.screen.view(), /TTFT 500ms obs · incomplete/);
  assert.doesNotMatch(s.screen.view(), /80\.0 tok\/s|OBS TPS|so far|pending/);
  assert.match(await s.command(), /Effective TPS —/);
  assert.equal(JSON.stringify(s.sm.getEntries()), before, "reading history writes nothing");
});

test("a session stays small: one record for each request, a start and a summary for each activity", async (t) => {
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
  const bytes = own.reduce((sum, entry) => sum + JSON.stringify(entry.data).length, 0);
  assert.deepEqual([s.requests.length, own.length], [40, 40 + 2 * 20]);
  assert.ok(bytes / 40 <= 4500, `${Math.round(bytes / 40)} bytes per request`);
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
  assert.deepEqual([record.sampleChunks, record.samplesComplete, record.samples.length], [chunks.length, true, 0]);
  assert.equal(record.responseMs, 375_000, "slow tools do not count as response time");
});

test("a sample that cannot be saved is reported once, ends the sampling and marks the recording incomplete", async (t) => {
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
  assert.deepEqual([s.requests[0].samplesComplete, s.requests[0].run.recordingComplete], [false, false]);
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
  assert.notEqual(second.runId, first.runId);
  assert.equal(second.requestIndex, 1);
});
