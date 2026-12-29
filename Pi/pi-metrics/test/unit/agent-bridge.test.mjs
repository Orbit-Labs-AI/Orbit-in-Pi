import assert from "node:assert/strict";
import test from "node:test";
import { createAgentMetricsBridge, createAgentMetricsBridgeV2 } from "../../src/agent-bridge.ts";
import { agentRate } from "../../src/contract/observation.ts";
import { readObservation } from "../../src/kit/metrics/observation.ts";
import { FREE, NO_COST } from "../support/pricing.mjs";

/** An agent whose session has the bridge, and what the bridge sent. */
function agent(t, create, options = {}) {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const handlers = new Map();
  const sent = [];
  let stored;
  create({
    source: "sdk",
    agentId: "child",
    sessionId: "parent",
    anchorId: "anchor",
    toolCallId: "call_X|fc_Y",
    emit: (data) => sent.push(data),
    ...options,
  })({ on: (name, handle) => handlers.set(name, handle) });
  const ctx = {
    model: { provider: "fixture", id: "alias" },
    getContextUsage: () => ({ tokens: 9500, contextWindow: 200_000, percent: 4.75 }),
    sessionManager: {
      getSessionId: () => "child-session",
      getSessionFile: () => "/s/child.jsonl",
      getLeafId: () => (stored ? "reply" : null),
      getEntry: () => ({ type: "message", id: "reply", parentId: null, message: stored }),
    },
  };
  const at = (time, name, event = {}) => {
    now = time;
    handlers.get(name)(event, ctx);
  };
  return {
    sent,
    at,
    see: (time, type, delta) =>
      at(time, "message_update", { assistantMessageEvent: { type, ...(delta === undefined ? {} : { delta }) } }),
    /** The reply ends; a later handler can change it before Pi stores it. */
    end(time, message, final = message) {
      stored = undefined;
      at(time, "message_end", { message });
      stored = final;
    },
  };
}

const reply = (usage, more = {}) => ({
  role: "assistant",
  provider: "fixture",
  model: "alias",
  content: [],
  stopReason: "stop",
  usage,
  ...more,
});

test("a request is reported at its start, its first token and its end, with the usage Pi stored and no text", (t) => {
  const { sent, at, see, end } = agent(t, createAgentMetricsBridge);
  at(0, "context_with_system");
  see(20_000, "text_delta", "");
  assert.equal(sent.length, 1);
  see(20_000, "thinking_delta", "PRIVATE");
  const message = reply({ output: 40, reasoning: 10 }, { responseModel: "actual", stopReason: "toolUse" });
  end(25_000, message, { ...message, usage: { output: 200, reasoning: 150 } });
  assert.equal(sent.length, 2, "the usage can still change");
  at(95_000, "turn_start");
  const done = sent[2];
  assert.deepEqual(
    [done.ttftMs, done.responseMs, done.elapsedMs, done.model, done.outputTokens],
    [20_000, 25_000, 95_000, "actual", 200],
  );
  assert.deepEqual([agentRate(done), done.reasoningStreamed], [40, true]);
  assert.doesNotMatch(JSON.stringify(sent), /PRIVATE|content/);
  at(95_000, "agent_end");
  assert.equal(sent.length, 3, "once");
  at(96_000, "context_with_system");
  assert.notEqual(sent.at(-1).requestId, sent[0].requestId);
  at(96_020, "session_shutdown");
  assert.deepEqual([sent.at(-1).state, sent.at(-1).ttftMs, sent.length], ["interrupted", null, 5]);
  at(96_020, "agent_settled");
  assert.equal(sent.length, 5);
  assert.ok(sent.every(readObservation));
});

test("reasoning decoded before the first token is told in tokens, or to receivers of old as yes or no", (t) => {
  const run = (events, options) => {
    const { sent, at, see, end } = agent(t, createAgentMetricsBridge, options);
    at(0, "context_with_system");
    for (const event of events) see(...event);
    end(12_000, reply({ output: 1200, reasoning: 1000 }));
    at(90_000, "agent_end");
    return sent.at(-1);
  };
  const json = (value) => JSON.parse(JSON.stringify(value));
  const late = [
    [500, "thinking_start"],
    [1500, "thinking_delta", ""],
    [10_000, "thinking_delta", "summary"],
    [10_100, "thinking_end"],
    [10_200, "text_delta", "answer"],
  ];
  assert.deepEqual([run(late).ttftMs, run(late).reasoningStreamed, agentRate(run(late))], [10_000, false, 105]);
  assert.equal(agentRate(json(run(late))), 100, "through JSON an old receiver would refuse the exact field");
  assert.equal(json(run(late, { extendedUsage: true })).hiddenReasoningTokens, 990);
  for (const first of [500, 501]) {
    const halfway = run([
      [0, "thinking_start"],
      [first, "thinking_delta", "x"],
      [1000, "thinking_end"],
    ]);
    assert.equal(readObservation(halfway).hiddenReasoningTokens, first, "without a jump at the middle");
    assert.equal(agentRate(halfway), (1200 - first) / ((12_000 - first) / 1000));
  }
});

test("a reply without a request, and one whose numbers contradict each other, are reported without them", (t) => {
  const { sent, at, end } = agent(t, createAgentMetricsBridge, { toolCallId: null });
  end(5, reply({ output: 5, reasoning: 10 }, { stopReason: "error" }));
  at(6, "agent_end");
  const done = sent.at(-1);
  assert.deepEqual(
    [done.state, done.timingBasis, done.ttftMs, done.outputTokens, agentRate(done)],
    ["complete", "unavailable", null, null, null],
  );
});

test("options that make no valid report fail where they are used", (t) => {
  const { at } = agent(t, createAgentMetricsBridge, { agentId: "two words" });
  assert.throws(() => at(0, "context_with_system"), /Invalid Pi Metrics agent bridge/);
});

test("the second contract adds the whole usage, the context, and the agent's place among others", (t) => {
  const { sent, at, see, end } = agent(t, createAgentMetricsBridgeV2, {
    source: "workflow-runner",
    parentAgentId: "root",
    toolCallId: "call_X|fc_Y/1",
  });
  at(0, "context_with_system");
  see(1500, "thinking_delta", "PRIVATE");
  end(
    3500,
    reply({
      input: 2000,
      output: 400,
      reasoning: 150,
      imageOutput: 401,
      cacheRead: 10_000,
      cacheWrite: 500,
      cacheWrite1h: 250,
      totalTokens: 12_900,
      cost: { ...NO_COST, total: 0.022, totalFromProvider: true },
    }),
  );
  at(6000, "agent_end");
  const { version, mode, parentAgentId, childSessionId, childSessionFile, contextTokens, contextWindow, ...done } =
    sent.at(-1);
  assert.deepEqual(
    [version, mode, parentAgentId, childSessionId, childSessionFile],
    [2, "workflow", "root", "child-session", "/s/child.jsonl"],
  );
  assert.deepEqual([contextTokens, contextWindow], [9500, 200_000]);
  assert.deepEqual(
    [done.inputTokens, done.cacheReadTokens, done.cacheWriteTokens, done.cacheWrite1hTokens, done.imageOutputTokens],
    [2000, 10_000, 500, 250, null],
  );
  assert.deepEqual([done.costUsd, sent.at(-1).costFromProvider, agentRate(sent.at(-1))], [0.022, true, 200]);
  assert.equal(
    JSON.stringify(sent.at(-1)).includes("costFromProvider"),
    false,
    "an old receiver would refuse the field",
  );
  assert.doesNotMatch(JSON.stringify(sent), /PRIVATE/);
});

test("an estimate of the context in place of usage is reported as no usage", (t) => {
  const { sent, at, end } = agent(t, createAgentMetricsBridgeV2);
  at(0, "context_with_system");
  end(
    10,
    reply(
      { ...FREE, input: 5000, output: 10, totalTokens: 9000, cost: NO_COST },
      { provider: "antigravity", stopReason: "toolUse" },
    ),
  );
  at(20, "turn_start");
  assert.deepEqual(
    [sent.at(-1).state, sent.at(-1).inputTokens, sent.at(-1).outputTokens, sent.at(-1).costUsd],
    ["complete", null, null, null],
  );
});
