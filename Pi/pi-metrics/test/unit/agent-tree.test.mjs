import assert from "node:assert/strict";
import test from "node:test";
import { agentsFixture, report, reportV2, REPLY_ID, SESSION_ID, started, worker } from "../support/agents.mjs";
import { catalogOf, close, FREE, tokens } from "../support/pricing.mjs";

const NEON = { input: 2, output: 12, cacheRead: 0.5, cacheWrite: 2 };
const session = (overrides) => ({
  key: "child",
  assistantId: REPLY_ID,
  sessionId: null,
  sessionFile: null,
  parentSession: null,
  parentAgentId: null,
  mode: "subagent",
  label: "child",
  toolCallId: null,
  nativeIncluded: false,
  provider: "p",
  model: "m",
  turns: 1,
  requests: 1,
  status: "complete",
  tokens: {
    ...tokens({ input: 1000, output: 250, cacheRead: 300 }),
    reasoning: 60,
    imageOutput: 0,
    cacheWrite1h: 0,
    cost: 0.02,
  },
  ...overrides,
});
/** Agents whose session files were read, without the files. */
const withSessions = (fixture, ...sessions) =>
  Object.defineProperty(fixture.agents.sessions, "agents", { value: sessions });

test("every way of working has its row, and only what Pi's totals miss is added to them", () => {
  const { agents: known, tool, usage, view } = agentsFixture();
  // The subagent tool of Pi reports the usage of its agents in its details alone.
  tool("subagent", "call-sub", {
    mode: "parallel",
    results: [
      {
        agent: "scout-1",
        model: "openai/gpt",
        exitCode: 0,
        usage: { ...FREE, input: 1000, output: 200, cacheRead: 3000, cost: 0.05, turns: 2 },
      },
      {
        agent: "scout-2",
        model: "openai/gpt",
        exitCode: null,
        status: "aborted",
        usage: { ...FREE, input: 500, output: 100, cacheRead: 1000, cost: 0.02 },
      },
    ],
  });
  // An orchestrator reports it with its result too, which Pi counts.
  const planned = { input: 2000, output: 400, cost: { ...FREE, total: 0.12 } };
  tool("orchestrator", "call-orch", { workers: [worker("planner", planned)] }, { usage: planned });
  known.tools.beginReply("reply-2");
  for (const kind of ["workflow", "ultra", "swarm", "boost", "teamwork"])
    usage(kind, { input: 400, cost: { ...FREE, total: 0.004 } });
  for (const note of ["input", "output", "output"])
    usage("translator", { input: 100, output: 30, cost: { ...FREE, total: 3 } }, { note });

  const shown = view();
  assert.deepEqual(shown.modes, [
    "main",
    "workflow",
    "ultra",
    "swarm",
    "boost",
    "teamwork",
    "orchestrator",
    "subagent",
    "translator",
  ]);
  const { input, output, cacheRead, cost } = shown.unattributed;
  assert.deepEqual([input, output, cacheRead], [1500, 300, 4000]);
  close(cost, 0.07);
  const { agents, active, failed, turns, nativeIncluded } = shown.mode("subagent");
  assert.deepEqual([agents, active, failed, turns, nativeIncluded], [2, 0, 1, 3, false]);
  assert.deepEqual([shown.mode("orchestrator").nativeIncluded, shown.mode("orchestrator").costUsd], [true, 0.12]);
  const translator = shown.mode("translator");
  assert.deepEqual([translator.agents, translator.turns, translator.costUsd], [2, 3, 9]);
  assert.equal(translator.nativeIncluded, true);
});

test("a reused call id cannot take another reply's report, file or parent", () => {
  for (const agentId of ["first", "second"]) {
    const fixture = agentsFixture();
    fixture.tool("swarm", "call-1", { workers: [worker("first", { input: 10, cost: 1 })] });
    fixture.report(reportV2({ anchorId: "other", agentId, costUsd: 2 }));
    const shown = fixture.view();
    assert.deepEqual(
      shown.nodes.slice(1).map((node) => node.costUsd),
      [1, 2],
    );
    assert.equal(shown.unattributed.cost, 3);
  }

  const fixture = agentsFixture();
  fixture.tool("swarm", "call-1", { workers: [worker("lead", { input: 10, cost: 1 })] });
  withSessions(fixture, session({ assistantId: "other", label: "lead", toolCallId: "call-1" }));
  assert.equal(fixture.view().unattributed.cost, 1.02);
  fixture.agents.tools.beginReply("other");
  fixture.tool("swarm", "call-1", {
    workers: [worker("lead", { input: 1 }), worker("follower", { input: 1 }, { parentAgentId: "lead" })],
  });
  const { nodes, node } = fixture.view();
  assert.equal(node("follower").parentAgentKey, nodes.filter((a) => a.agentId === "lead").at(-1).agentKey);
});

test("reports from workers with the same name and call id on different replies remain inspectable", () => {
  const { agents, report: send, view } = agentsFixture();
  for (const anchorId of [REPLY_ID, "other"]) send(reportV2({ anchorId, requestId: anchorId }));
  const keys = view()
    .nodes.slice(1)
    .map(({ agentKey }) => agentKey);
  assert.equal(new Set(keys).size, 2);
  assert.deepEqual(
    keys.map((key) => agents.inspect(key, {}).requests.length),
    [1, 1],
  );
});

test("agents of one tool call stay apart, and their own reports add timing but no second usage", () => {
  const { tool, report: send, agents, view } = agentsFixture();
  tool("swarm", "call-1", {
    workers: [
      worker("w-1", { input: 100, output: 50, cost: 0.01 }),
      worker("w-2", { input: 200, output: 80, cost: 0.02 }),
    ],
  });
  const usage = { reasoningTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, cacheWrite1hTokens: 0 };
  send(reportV2({ agentId: "w-1", ttftMs: 500, inputTokens: 100, outputTokens: 50, costUsd: 0.01, ...usage }));
  send(reportV2({ agentId: "w-2", ttftMs: 900, inputTokens: 200, outputTokens: 80, costUsd: 0.02, ...usage }));
  const shown = view();
  assert.equal(shown.nodes.length, 3);
  assert.deepEqual([shown.node("w-1").ttftMs, shown.node("w-2").ttftMs], [500, 900]);
  assert.equal(agents.inspect(shown.node("w-2").agentKey, {}).requests.length, 1);
  assert.equal(shown.unattributed.input, 300);
  close(shown.unattributed.cost, 0.03);
});

test("agents of one call that nobody else counted are all counted, from their reports or their files", () => {
  const reported = agentsFixture();
  for (const [at, agentId] of ["w-1", "w-2", "w-3"].entries())
    reported.report(
      reportV2({
        source: "swarm",
        agentId,
        requestId: `r${at}`,
        inputTokens: 1000 * (at + 1),
        costUsd: 0.01 * (at + 1),
      }),
    );
  assert.equal(reported.view().unattributed.input, 6000);
  close(reported.view().unattributed.cost, 0.06);

  const read = agentsFixture();
  withSessions(
    read,
    session({ sessionId: "a", toolCallId: "call-1", label: "a" }),
    session({ sessionId: "b", toolCallId: "call-1", label: "b" }),
  );
  assert.deepEqual([read.view().unattributed.input, read.view().unattributed.output], [2000, 500]);
});

test("an agent that runs shows what it reported, and its final result replaces it", () => {
  const { agents, tool, report: send, view } = agentsFixture();
  agents.tools.progress("call-1", "subagent", { mode: "single", results: [{ agent: "scout", status: "running" }] });
  assert.equal(view().activeAgents, 1);
  send(
    reportV2({
      source: "subagent",
      agentId: "scout",
      mode: "subagent",
      inputTokens: 1500,
      outputTokens: 300,
      costUsd: 0.025,
    }),
  );
  assert.deepEqual(
    [view().node("scout").tokens.input, view().node("scout").ttftMs, view().unattributed.output],
    [1500, 20_000, 300],
  );
  const both = { ...FREE, input: 2500, output: 500, cacheRead: 9000, cacheWrite: 600, cost: 0.04, turns: 2 };
  tool("subagent", "call-1", { mode: "single", results: [{ agent: "scout", exitCode: 0, usage: both }] });
  assert.equal(view().nodes.length, 2);
  assert.deepEqual([view().unattributed.input, view().unattributed.output], [2500, 500]);
  close(view().unattributed.cost, 0.04);
});

test("the file of an agent completes what it could not report, and adds nothing to what its tool counted", () => {
  const partial = agentsFixture();
  partial.report(report({ agentId: "worker", source: "subagent" }));
  assert.equal(partial.view().unattributed.output, 0, "output alone is no usage one could add up");
  withSessions(partial, session({ sessionId: "s", label: "worker", toolCallId: "call-1" }));
  partial.agents.sessions.version++;
  assert.deepEqual([partial.view().nodes.length, partial.view().node("worker").ttftMs], [2, 20_000]);
  assert.deepEqual(
    [partial.view().unattributed.input, partial.view().unattributed.output, partial.view().unattributed.reasoning],
    [1000, 250, 60],
  );

  // The tool, the agent and its file each have another name for it.
  const counted = agentsFixture();
  counted.tool("subagent", "call-1", {
    mode: "parallel",
    results: [
      { agent: "a", exitCode: 0, usage: { ...FREE, input: 1000, output: 200, cost: 0.02 } },
      { agent: "b", exitCode: 0, usage: { ...FREE, input: 1500, output: 300, cost: 0.03 } },
    ],
  });
  counted.report(
    reportV2({
      agentId: "run-7f3a",
      childSessionId: "s",
      childSessionFile: "/s/a.jsonl",
      inputTokens: 1000,
      costUsd: 0.02,
    }),
  );
  withSessions(
    counted,
    session({ sessionId: "s", sessionFile: "/s/a.jsonl", label: "run-7f3a", toolCallId: "call-1" }),
  );
  close(counted.view().unattributed.cost, 0.05);
  assert.equal(counted.view().unattributed.input, 2500);
});

test("a run in a continued session counts its own requests, not the history of the file", () => {
  const { report: send, ...fixture } = agentsFixture();
  const file = { childSessionId: "s", childSessionFile: "/s/a.jsonl" };
  send(reportV2({ ...file, agentId: "run-1", costUsd: 1 }));
  send(reportV2({ ...file, agentId: "run-2", toolCallId: "call-2", costUsd: 2 }));
  withSessions(
    fixture,
    session({ sessionId: "s", sessionFile: "/s/a.jsonl", tokens: { ...session().tokens, cost: 53 } }),
  );
  assert.equal(fixture.view().unattributed.cost, 3);
});

test("an agent Pi's totals turn out to hold is taken out again", () => {
  const fixture = agentsFixture();
  fixture.report(reportV2({ childSessionFile: "/s/a.jsonl", toolCallId: null }));
  assert.equal(fixture.view().unattributed.input, 1000);
  withSessions(fixture, session({ sessionFile: "/s/a.jsonl", nativeIncluded: true }));
  fixture.agents.sessions.version++;
  assert.deepEqual([fixture.view().unattributed.input, fixture.view().node("worker-1").nativeIncluded], [0, true]);
});

test("usage an extension reports for a tool call is that of its agent, and without the call nobody claims to know", () => {
  const usage = { input: 1000, output: 200, cost: { ...FREE, total: 0.05 } };
  const details = {
    results: [{ agent: "reviewer", exitCode: 0, usage: { ...FREE, input: 1000, output: 200, cost: 0.05 } }],
  };

  const named = agentsFixture();
  named.usage("subagent", usage, { note: "toolCallId:call-1" });
  named.tool("subagent", "call-1", details);
  assert.deepEqual([named.view().unattributed.cost, named.view().unresolvedOverlap], [0, false]);
  assert.deepEqual(
    [named.view().mode("subagent").agents, named.view().mode("subagent").costUsd],
    [1, 0.05],
    "one agent, not two",
  );

  const unnamed = agentsFixture();
  unnamed.usage("subagent", usage, { note: "reviewed" });
  unnamed.tool("subagent", "call-1", details);
  assert.deepEqual([unnamed.view().unattributed.cost, unnamed.view().unresolvedOverlap], [0, true]);

  const apart = agentsFixture();
  apart.usage("subagent", { input: 5000, output: 10 }, { note: "another" });
  apart.tool("subagent", "call-1", details);
  assert.deepEqual(
    [apart.view().unattributed.cost, apart.view().unresolvedOverlap],
    [0.05, false],
    "neither can hold the other",
  );
});

test("agents find their parents by key or id, and a loop or a stranger leads to the top", () => {
  const { tool, report: send, view } = agentsFixture();
  tool("orchestrator", "tree", {
    workers: [
      worker("lead", { input: 100 }),
      worker("sub", { input: 80 }, { parentAgentId: "lead" }),
      worker("orphan", { input: 50 }, { parentAgentId: "missing" }),
      worker("of-bus", { input: 60 }, { parentAgentId: "coord" }),
    ],
  });
  const agent = (agentId, toolCallId, parentAgentId) =>
    send(
      reportV2({
        source: "swarm",
        agentId,
        requestId: `r-${agentId}`,
        toolCallId,
        parentAgentId,
        childSessionId: `s-${agentId}`,
      }),
    );
  agent("coord", "bus", null);
  agent("bus-of-lead", "tree", "lead");
  agent("bus-of-coord", "bus", "coord");
  agent("by-prefix", "bus", "agent:coord");
  agent("of-session", "bus", SESSION_ID);
  agent("loop-a", "loop", "loop-b");
  agent("loop-b", "loop", "loop-a");
  const shown = view();
  const parentIn = (nodes, id) => {
    const { parentAgentKey } = nodes.find(({ agentId }) => agentId === id);
    return nodes.find(({ agentKey }) => agentKey === parentAgentKey)?.agentId;
  };
  for (const [id, expected] of [
    ["lead", SESSION_ID],
    ["sub", "lead"],
    ["orphan", SESSION_ID],
    ["of-bus", "coord"],
    ["bus-of-lead", "lead"],
    ["bus-of-coord", "coord"],
    ["by-prefix", "coord"],
    ["of-session", SESSION_ID],
    ["loop-a", SESSION_ID],
    ["loop-b", "loop-a"],
  ])
    assert.equal(parentIn(shown.nodes, id), expected, id);
  send(
    reportV2({
      source: "swarm",
      agentId: "coord",
      requestId: "later",
      toolCallId: "bus",
      parentAgentId: "bus-of-lead",
    }),
  );
  assert.equal(parentIn(view().nodes, "coord"), "bus-of-lead", "one that moved is shown where it went");
});

test("even long legacy worker names give distinct, stable keys that fit a dashboard question", () => {
  const source = agentsFixture();
  const call = "c".repeat(1024);
  source.tool("subagent", call, { results: [worker("one", { input: 10 })] }, { entryId: null });
  const saved = source.agents.tools.toStore(call, "subagent");
  const prefix = "p".repeat(16 * 1024);
  saved.children = ["a", "b"].map((suffix) => ({ ...saved.children[0], agentId: prefix + suffix }));
  const restored = () => {
    const { agents, view } = agentsFixture();
    agents.tools.restoreChildren(saved);
    return view()
      .nodes.slice(1)
      .map(({ agentKey, agentId }) => {
        assert.ok(agentKey.length <= 16 * 1024);
        assert.ok(agentId.startsWith(prefix));
        assert.deepEqual(agents.inspect(agentKey), { requests: [] });
        return agentKey;
      });
  };
  const keys = restored();
  assert.equal(new Set(keys).size, 2);
  assert.deepEqual(restored(), keys);
});

test("an id that repeats means the agent of the same call and source", () => {
  const { report: send, view } = agentsFixture();
  for (const [source, toolCallId] of [
    ["swarm", "one"],
    ["swarm", "two"],
    ["boost", "two"],
  ])
    send(
      reportV2({
        source,
        agentId: "lead",
        requestId: `${source}-${toolCallId}`,
        toolCallId,
        childSessionId: `${source}-${toolCallId}`,
      }),
    );
  send(reportV2({ source: "boost", agentId: "sub", requestId: "sub", toolCallId: "two", parentAgentId: "lead" }));
  assert.equal(view().node("sub").parentAgentKey, "agent:boost\0lead");
});

test("tokens that come without a price are estimated like Pi's own, and marked", () => {
  const { agents, tool, report: send, view } = agentsFixture({ catalog: catalogOf({ "google/gemini-4-neon": NEON }) });
  tool("teamwork", "call-1", {
    members: [
      worker("free", { input: 1000, output: 100 }, { provider: "antigravity", model: "gemini-4-neon" }),
      worker("paid", { input: 1, cost: { total: 1 } }, { model: "openai-sub-1/o" }),
      worker("billed", { input: 1, cost: { total: 1, totalFromProvider: true } }, { model: "openai-sub-1/o" }),
      worker(
        "nothing",
        { input: 1, cost: { total: 0, totalFromProvider: true } },
        { model: "antigravity/gemini-4-neon" },
      ),
    ],
  });
  send(reportV2({ agentId: "step", toolCallId: null, provider: "antigravity", model: "gemini-4-neon", costUsd: null }));
  const shown = view();
  const price = (id) => [shown.node(id).tokens.cost, shown.node(id).tokens.equivalentCost];
  for (const amount of price("free")) close(amount, 0.0032);
  assert.deepEqual(
    [price("paid"), price("billed"), price("nothing")],
    [
      [1, 1],
      [1, undefined],
      [0, undefined],
    ],
  );
  close(shown.node("step").tokens.cost, (1000 * 2 + 200 * 12 + 8000 * 0.5 + 300 * 2 + 200 * 4) / 1e6);
  close(shown.unattributed.equivalentCost, 1.0032 + shown.node("step").tokens.cost);
  const [request] = agents.inspect(shown.node("step").agentKey, {}).requests;
  assert.equal(request.costUsd, shown.node("step").tokens.cost, "its request shows the price that was added");
});

test("a report costs the same however many came before it, and only what changed is counted anew", () => {
  for (const before of [100, 10_000]) {
    let priced = 0;
    const catalog = { isPlan: () => (priced++, false) };
    const { report: send, view } = agentsFixture({ catalog });
    const step = (n) => reportV2({ agentId: `agent-${n % 20}`, requestId: `request-${n}`, toolCallId: null });
    for (let n = 0; n < before; n++) send(step(n));
    view();
    priced = 0;
    send(started(step(before)));
    send(step(before));
    assert.equal(priced, 1, "one price for one request that ended");
    const shown = view();
    assert.equal(shown.unattributed.input, 1000 * (before + 1));
    close(shown.mode("swarm").costUsd, 0.04 * (before + 1));
    assert.deepEqual([shown.nodes.length, shown.activeAgents], [21, 0]);
  }
});

test("the models a codemode script called have a row whose usage Pi already counts, each script once", () => {
  const { agents, view } = agentsFixture();
  const models = (cost) => ({ ...session().tokens, cost });
  const script = (entryId, toolCallId, isError, totals) =>
    agents.tools.finishScript({ entryId, toolCallId, toolName: "codemode", details: {}, totals, isError }, totals);
  assert.equal(script("e1", "c1", false, models(0.003)), true);
  assert.equal(script("e1", "c1", false, models(0.003)), false, "its end and its stored result tell the same");
  assert.equal(script("e2", "c2", true, models(0.005)), true);
  agents.tools.activeScripts = 1;
  const node = view().nodes.find(({ agentKey }) => agentKey === "codemode:models");
  assert.deepEqual([node.turns, node.status, view().unattributed.cost], [2, "running", 0]);
  close(node.costUsd, 0.008);
  agents.tools.activeScripts = 0;
  assert.equal(view().mode("codemode").failed, 1);
});
