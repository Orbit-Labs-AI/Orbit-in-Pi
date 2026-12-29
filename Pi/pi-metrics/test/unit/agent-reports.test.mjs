import assert from "node:assert/strict";
import test from "node:test";
import { agentRate } from "../../src/contract/observation.ts";
import { AGENT_EVENT, AGENT_EVENT_V2 } from "../../src/kit/metrics/contract.ts";
import { readObservation } from "../../src/kit/metrics/observation.ts";
import { agentsFixture, report, reportV2, started } from "../support/agents.mjs";

test("a report holds identifiers and sound measurements, or it is refused", () => {
  assert.deepEqual(readObservation(report()), report());
  const { elapsedMs: _gone, ...incomplete } = report();
  for (const bad of [
    incomplete,
    null,
    [],
    "text",
    report({ extra: "PRIVATE" }),
    report({ toString: 1 }),
    report({ elapsedMs: NaN }),
    report({ responseMs: Infinity }),
    report({ responseMs: -1 }),
    report({ ttftMs: 25_001 }),
    report({ responseMs: 30_001 }),
    report({ outputTokens: "200" }),
    report({ outputTokens: 0.2 }),
    report({ outputTokens: null }),
    report({ reasoningTokens: 201 }),
    report({ hiddenReasoningTokens: 151 }),
    report({ reasoningStreamed: "no" }),
    report({ sequence: Number.MAX_SAFE_INTEGER + 1 }),
    report({ model: "two\nlines" }),
    report({ agentId: "x\x1b[2J" }),
    report({ anchorId: "" }),
    report({ source: "x".repeat(257) }),
    report({ toolCallId: "call\0Y" }),
    report({ stopReason: "anything" }),
    report({ stopReason: null }),
    report({ state: "running" }),
    report({ timingBasis: "unavailable" }),
    report({ timingBasis: "tool_duration" }),
    started(report(), { ttftMs: 1 }),
  ])
    assert.equal(readObservation(bad), undefined, JSON.stringify(bad));
  const sent = report();
  const kept = readObservation(sent);
  sent.outputTokens = 500;
  assert.equal(kept.outputTokens, 200, "its sender may use the object again");
});

test("a report of the second contract also holds usage whose parts fit", () => {
  assert.deepEqual(readObservation(reportV2()), reportV2());
  assert.deepEqual(readObservation(reportV2({ costUsd: 0, costFromProvider: true })).costFromProvider, true);
  for (const bad of [
    reportV2({ version: 1 }),
    reportV2({ mode: "guessed" }),
    reportV2({ imageOutputTokens: 201 }),
    reportV2({ cacheWrite1hTokens: 501 }),
    reportV2({ childSessionFile: "/tmp/bad\npath.jsonl" }),
    reportV2({ costUsd: null, costFromProvider: true }),
    started(reportV2(), { inputTokens: 100 }),
  ])
    assert.equal(readObservation(bad), undefined, JSON.stringify(bad));
});

test("an agent's rate is what it decoded while it streamed, and without a stream there is none", () => {
  assert.equal(agentRate(report()), 40, "the reasoning is part of the output");
  assert.equal(agentRate(report({ elapsedMs: 900_000 })), 40, "the time of its tools does not count");
  assert.equal(agentRate(report({ hiddenReasoningTokens: 50 })), 30);
  assert.equal(agentRate(report({ reasoningStreamed: false })), 10, "what a sender of old says: all of it was hidden");
  assert.equal(agentRate(report({ reasoningStreamed: false, hiddenReasoningTokens: 0 })), 40);
  for (const none of [
    started(report()),
    report({ ttftMs: null }),
    report({ ttftMs: 25_000 }),
    report({ ttftMs: 23_001 }),
    report({ state: "interrupted" }),
    report({ stopReason: "error" }),
    report({ stopReason: "deferred" }),
    report({ outputTokens: 0, reasoningTokens: 0 }),
    report({ reasoningStreamed: false, reasoningTokens: 200 }),
    report({ timingBasis: "unavailable", ttftMs: null, responseMs: null, elapsedMs: null }),
  ])
    assert.equal(agentRate(none), null);
});

test("a request is reported in order, once, by the agent it belongs to", () => {
  const { agents, report: send } = agentsFixture();
  const { observations } = agents;
  const saved = [];
  const save = (type, data) => saved.push([type, data]);
  const refused = (value, why) => {
    const before = observations.rejected;
    send(value, save);
    assert.equal(observations.rejected, before + 1, why);
  };
  const ignored = (value) => {
    const before = observations.rejected;
    assert.equal(send(value, save), false);
    assert.equal(observations.rejected, before);
  };
  const first = started(report());
  send(first, save);
  ignored(first);
  assert.deepEqual([observations.runningCount, saved.length], [1, 0], "a request that runs is not saved yet");
  send(started(report(), { sequence: 1, elapsedMs: 20_000, ttftMs: 20_000 }), save);
  refused(report({ ttftMs: 19_999 }), "the first token came when it came");
  refused(report({ sessionId: "another" }), "another session");
  refused(report({ anchorId: "absent" }), "a branch that was left");
  refused(report({ anchorId: "other" }), "it does not move");
  refused(report({ toolCallId: "another" }), "nor does its call change");
  send(report(), save);
  ignored(report());
  ignored(first);
  refused(report({ outputTokens: 300 }), "the same report says two things");
  refused(report({ sequence: 3 }), "a request ends once");
  assert.deepEqual(saved, [[AGENT_EVENT, report()]]);
  send(report({ agentId: "worker-2" }), save);
  assert.equal(observations.agents.size, 2, "ids of requests are the agent's own");
  send(reportV2({ agentId: "worker-3" }), save);
  assert.equal(saved.at(-1)[0], AGENT_EVENT_V2);
});

test("a report that could not be saved can be sent again", () => {
  const { agents, report: send } = agentsFixture();
  assert.equal(
    send(report(), () => false),
    false,
  );
  assert.equal(agents.observations.agents.size, 0);
  assert.equal(send(report()), true);
});

test("stored reports are shown on their branch, a running one as interrupted, and their agents are history", () => {
  const { agents, report: send } = agentsFixture();
  const { observations } = agents;
  const store = (data, onBranch) => observations.restore({ data: structuredClone(data) }, onBranch);
  store(report(), true);
  store(report({ requestId: "elsewhere" }), false);
  store(started(report(), { requestId: "pending" }), true);
  store({ broken: true }, true);
  assert.deepEqual(
    observations.requests.map(({ requestId, state }) => [requestId, state]),
    [
      ["request-1", "complete"],
      ["pending", "interrupted"],
    ],
  );
  assert.deepEqual([observations.runningCount, observations.latest.requestId], [0, "pending"]);
  assert.equal(
    send(report({ requestId: "elsewhere" }), () => assert.fail("the session has it")),
    false,
    "nor is it copied to this branch when it is sent again",
  );
  const refused = (value) => {
    const before = observations.rejected;
    send(value);
    return observations.rejected === before + 1;
  };
  assert.ok(refused(report({ requestId: "late" })), "an agent from before the session was opened");
  assert.ok(refused(report({ requestId: "pending" })), "its end cannot arrive any more either");
  assert.equal(send(report({ agentId: "new" })), true);
});

test("swarm and background workers can report new work after a restart, once and on their branch", () => {
  for (const mode of ["swarm", "background"]) {
    const { agents, report: send } = agentsFixture();
    const { observations } = agents;
    observations.restore({ data: reportV2({ mode }) }, true);
    const next = reportV2({ mode, requestId: "new-work" });
    send(next);
    send(next);
    assert.deepEqual(
      observations.requests.map(({ requestId }) => requestId),
      ["request-1", "new-work"],
    );
    assert.equal(observations.rejected, 0);
    send({ ...next, requestId: "other-branch", anchorId: "absent" });
    assert.equal(observations.rejected, 1);
  }
});

test("after a move in the tree, an agent that still ran reports to nobody", () => {
  const before = agentsFixture();
  before.report(started(report()));
  const after = agentsFixture({ previous: before.agents.observations });
  const later = agentsFixture({ previous: after.agents.observations });
  for (const { agents, report: send } of [after, later]) {
    send(report(), () => assert.fail("nothing may be saved"));
    assert.deepEqual([agents.observations.rejected, agents.observations.requests.length], [1, 0]);
  }
  assert.equal(after.report(report({ agentId: "another" })), true);
});

test("the requests of an agent are weighted by their streams, and agents beside each other do not add up", () => {
  const { agents, report: send } = agentsFixture();
  send(report());
  send(report({ requestId: "b", ttftMs: 1000, responseMs: 3000, outputTokens: 150, reasoningTokens: 10 }));
  send(started(report(), { requestId: "c" }));
  send(report({ agentId: "worker-2", ttftMs: 100, responseMs: 10_100, outputTokens: 100, reasoningTokens: 0 }));
  const [first, second] = [...agents.observations.agents.values()];
  assert.deepEqual([first.rate, first.covered, first.count, first.running, first.status], [50, 2, 3, 1, "running"]);
  assert.deepEqual([second.rate, second.status], [10, "complete"]);
  send(report({ requestId: "c", stopReason: "error" }));
  assert.deepEqual([first.running, first.status, first.totals.output], [0, "error", 550]);
});
