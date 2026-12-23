import assert from "node:assert/strict";
import test from "node:test";
import { observation, subagentDetails } from "../support/agent-fixture.mjs";
import { metricsSession, reply, usage } from "../support/session.mjs";

const AGENT = "orbit.pi-metrics.agent.v1";
const DELEGATION = "orbit.pi-metrics.delegation.v1";
const CHILD = "orbit.pi-metrics.child.v1";
const QUOTA = "orbit.pi-metrics.quota.v1";

/** A session with one finished reply, and an observation that names it as its anchor. */
async function sessionWithReply(t, options) {
  const s = await metricsSession(t, options);
  await s.emit("session_start");
  const { id } = await s.respond();
  return { s, seen: (overrides) => observation({ sessionId: "test-session", anchorId: id, ...overrides }) };
}

const toolResult = (overrides) => ({
  role: "toolResult",
  toolCallId: "call-1",
  toolName: "subagent",
  content: [],
  isError: false,
  timestamp: 3,
  ...overrides,
});

test("an agent's report counts once, whether it comes over the bus, with a tool's details or both", async (t) => {
  const { s, seen } = await sessionWithReply(t);
  const own = JSON.stringify(s.requests);
  const report = seen();
  s.pi.events.emit(AGENT, report);
  const result = { details: { piMetrics: [report] } };
  await s.emit("tool_execution_update", { toolCallId: "call-1", toolName: "subagent", partialResult: result });
  await s.emit("tool_execution_end", { toolCallId: "call-1", toolName: "subagent", result, isError: false });
  assert.equal(s.saved(AGENT).length, 1);
  assert.equal(JSON.stringify(s.requests), own, "the session's own measurements stay as they are");
  assert.match(s.screen.view(), /IN 120 +↙ OUT 40/, "and so do its totals");
  assert.match(s.screen.view(), /AGENT fixture\/worker-1.*TTFT 20\.00s.*TPS 40\.0/);
  assert.match(await s.details(), /fixture\/worker-1:.*coverage 1\/1/);
  await s.emit("session_start");
  s.pi.events.emit(AGENT, report);
  assert.equal(s.saved(AGENT).length, 1, "nor again after a restart");
});

test("an agent's report belongs to its branch, and one that breaks the contract is counted but never kept", async (t) => {
  const { s, seen } = await sessionWithReply(t);
  const before = s.sm.getLeafId();
  s.pi.events.emit(AGENT, seen());
  const reported = s.sm.getLeafId();
  s.sm.branch(before);
  await s.emit("session_tree");
  s.pi.events.emit(AGENT, seen());
  assert.doesNotMatch(s.screen.view(), /AGENT fixture/);
  s.sm.branch(reported);
  await s.emit("session_tree");
  assert.match(s.screen.view(), /AGENT fixture\/worker-1/);
  s.pi.events.emit(AGENT, seen({ sessionId: "wrong", requestId: "new" }));
  s.pi.events.emit(AGENT, seen({ requestId: "new", content: "PRIVATE" }));
  const partialResult = { details: { piMetrics: [seen()] } };
  await s.emit("tool_execution_update", { toolCallId: "wrong", toolName: "subagent", partialResult });
  assert.match(s.screen.view(), /3 agent events rejected/);
  assert.doesNotMatch(JSON.stringify(s.sm.getEntries()), /PRIVATE/);
  await s.emit("session_shutdown");
  assert.equal(s.bus.size, 0, "an ended session listens no more");
});

test("a report that could not be saved can be sent again", async (t) => {
  const { s, seen } = await sessionWithReply(t, { mode: "json" });
  s.failSaving(true);
  s.pi.events.emit(AGENT, seen());
  assert.equal(s.saved(AGENT).length, 0);
  s.failSaving(false);
  s.pi.events.emit(AGENT, seen());
  assert.equal(s.saved(AGENT).length, 1);
});

test("reports an earlier extension sends before the session is restored are not lost", async (t) => {
  const s = await metricsSession(t);
  const anchorId = s.sm.appendMessage(reply());
  s.pi.events.emit(AGENT, observation({ sessionId: "test-session", anchorId, toolCallId: null }));
  s.pi.events.emit(QUOTA, {
    version: 1,
    sessionId: "test-session",
    source: "test",
    provider: "fixture",
    observedAt: new Date().toISOString(),
    groups: [],
  });
  await s.emit("session_start");
  assert.deepEqual([s.saved(AGENT).length, s.saved(QUOTA).length], [1, 1]);
});

test("a subagent's result keeps its numbers for each of its agents, and the tool's own usage counts once", async (t) => {
  const s = await metricsSession(t);
  await s.emit("session_start");
  await s.emit("agent_start");
  await s.emit("context_with_system", { messages: [] });
  await s.finish(reply({ stopReason: "toolUse" }));
  const details = subagentDetails("parallel");
  details.results.push({ ...details.results[0], agent: "worker-2" });
  const result = toolResult({ details, usage });
  await s.emit("tool_execution_update", { toolCallId: "call-1", toolName: "subagent", partialResult: result });
  assert.equal(s.saved(DELEGATION).length, 0, "a partial result is no sum");
  const stored = s.sm.appendMessage(result);
  await s.emit("turn_start");
  await s.emit("turn_start");
  assert.equal(s.saved(DELEGATION).length, 1);
  assert.deepEqual([s.saved(DELEGATION)[0].results.length, s.saved(DELEGATION)[0].toolResultEntryId], [2, stored]);
  assert.doesNotMatch(JSON.stringify(s.saved(DELEGATION)), /PRIVATE|ttftMs|responseMs/);
  assert.match(s.screen.view(), /OUT 80/, "the reply's 40 and the tool's 40");
  const text = await s.details();
  assert.match(text, /breakdown only · usage only, no observed TTFT\/TPS/);
  assert.match(text, /Native totals already include child usage from top-level tool reports/);
  assert.match(text, /call-1\[2\].*worker-2.*OUT 200/);
  await s.emit("session_start");
  await s.emit("turn_start");
  assert.equal(s.saved(DELEGATION).length, 1, "nor saved again after a restart");
  s.sm.resetLeaf();
  await s.emit("session_tree");
  assert.doesNotMatch(await s.details(), /worker-2/);
});

test("a subagent's numbers that cannot be saved do not cost the request its record", async (t) => {
  const s = await metricsSession(t);
  await s.emit("session_start");
  await s.emit("agent_start");
  await s.emit("context_with_system", { messages: [] });
  s.clock.tick(100);
  await s.delta("text_delta", "fixture");
  s.clock.tick(1100);
  await s.finish(reply({ stopReason: "toolUse" }));
  s.sm.appendMessage(toolResult({ details: subagentDetails() }));
  s.failSaving((type) => type === DELEGATION);
  await s.emit("turn_start");
  assert.deepEqual([s.requests.length, s.requests[0].outputTps, s.requests[0].ttftMs], [1, 40, 100]);
  assert.equal(s.saved(DELEGATION).length, 0);
});

test("a subagent that a codemode script ran is counted once, at its final cost, and kept with the session", async (t) => {
  const s = await metricsSession(t);
  await s.emit("session_start");
  await s.emit("agent_start");
  await s.emit("context_with_system", { messages: [] });
  const nested = { toolCallId: "sub-1", toolName: "subagent", parentToolCallId: "cm-1" };
  const script = { toolCallId: "cm-1", toolName: "codemode" };
  const running = {
    content: [],
    details: {
      mode: "single",
      results: [
        { agent: "worker", model: "fixture/model", exitCode: -1, usage: { input: 10, output: 20, cost: 0.05 } },
      ],
    },
  };
  await s.emit("tool_execution_start", { ...script, args: { code: "await tools.subagent({})" } });
  await s.emit("tool_execution_start", { ...nested, args: {} });
  await s.emit("tool_execution_update", { ...nested, partialResult: running });
  const result = { content: [], details: subagentDetails() };
  await s.emit("tool_execution_end", { ...nested, result, isError: false });
  await s.emit("tool_execution_end", { ...script, result: { content: [], details: { calls: [] } }, isError: false });
  assert.match(await s.command(), /\(\+\$0\.2 unattributed child\)/);
  const saved = s.saved(CHILD);
  assert.deepEqual([saved.length, saved[0].children[0].status], [1, "complete"], "Pi keeps no nested results");
  await s.emit("session_tree");
  assert.match(await s.command(), /\(\+\$0\.2 unattributed child\)/);
});

test("other extensions learn which reports are understood, when the session starts and whenever they ask", async (t) => {
  const s = await metricsSession(t, { mode: "print" });
  const announced = [];
  s.pi.events.on("orbit.pi-metrics.capabilities", (data) => announced.push(data));
  const ask = (data) => s.pi.events.emit("orbit.pi-metrics.capabilities.request", data);
  ask({ requester: "pi-antigravity" });
  assert.deepEqual([announced.length, announced[0].sessionId], [1, null], "also before the session starts");
  await s.emit("session_start");
  assert.deepEqual(
    { ...announced.at(-1), version: undefined, modes: undefined },
    {
      contract: "orbit.pi-metrics.capabilities.v1",
      product: "pi-metrics",
      version: undefined,
      sessionId: "test-session",
      observations: [AGENT, "orbit.pi-metrics.agent.v2", QUOTA],
      usageMarker: "orbit.pi-metrics.usage.v1",
      modes: undefined,
    },
  );
  assert.ok(announced.at(-1).modes.includes("swarm"));
  ask("not a request");
  assert.equal(announced.length, 2);
});
