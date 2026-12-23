import assert from "node:assert/strict";
import test from "node:test";
import { delegationOf, readChildren, readDelegation } from "../../src/agents/stored-children.ts";
import { childrenIn } from "../../src/agents/tool-children.ts";
import { modeOf } from "../../src/contract/observation.ts";
import { agentsFixture, worker } from "../support/agents.mjs";
import { FREE } from "../support/pricing.mjs";

const read = (toolName, details, more = {}) =>
  childrenIn(details, { toolName, toolCallId: "call-1", entryId: null, native: false, status: "complete", ...more });

test("the name of a tool, of a kind of usage or of a source tells how its agents work", () => {
  const names = {
    workflow: ["run_workflow", "dag", "deploy_flow"],
    ultra: ["ultra", "ultra-solve", "ultraplan"],
    swarm: ["swarm_worker", "hive"],
    boost: ["boost", "boost_agent"],
    teamwork: ["teammate", "team-review"],
    orchestrator: ["orchestrator", "workbench"],
    subagent: ["invoke_subagent", "delegate", "anything else", ""],
    codemode: ["codemode", "models.classify"],
    background: ["pi-background-task", "task_status", "bg"],
    translator: ["orbit.translator.usage.v1"],
  };
  for (const [mode, hints] of Object.entries(names)) for (const hint of hints) assert.equal(modeOf(hint), mode, hint);
});

test("agents are read from whatever list a tool keeps them in, with numbers and names and nothing else", () => {
  const [child, second] = read("workflow", {
    results: [],
    steps: [
      {
        stepName: "build\n\x1b[2Jit",
        agentId: "b-1",
        model: "google/gemini-4-neon",
        prompt: "PRIVATE",
        state: "in_progress",
        parentAgentId: "root",
        sessionId: "child-1",
        sessionFile: null,
        sessionPath: "/s/child.jsonl",
        durationMs: 1200,
        usage: {
          inputTokens: 500,
          output_tokens: 150,
          thinking_tokens: 999,
          cache_read_tokens: 1000,
          turns: 3,
          cost: { total: 0.01 },
        },
      },
      {
        name: "second",
        responseModel: "opus",
        provider: "anthropic",
        stopReason: "error",
        usage: { input: 1, totalTokens: 7, costUsd: 0.5 },
      },
    ],
  });
  assert.doesNotMatch(JSON.stringify(child), /PRIVATE/);
  const {
    mode,
    slot,
    agentId,
    label,
    provider,
    model,
    status,
    turns,
    parentAgentId,
    sessionId,
    sessionFile,
    durationMs,
  } = child;
  assert.deepEqual([mode, slot, agentId, label], ["workflow", 1, "b-1", "build [2Jit"]);
  assert.deepEqual([provider, model, status, turns, parentAgentId], ["google", "gemini-4-neon", "running", 3, "root"]);
  assert.deepEqual(
    [sessionId, sessionFile, durationMs],
    ["child-1", "/s/child.jsonl", 1200],
    "no file is no session, a path is",
  );
  assert.deepEqual(child.tokens, {
    ...child.tokens,
    input: 500,
    output: 150,
    reasoning: 150,
    cacheRead: 1000,
    totalTokens: 1650,
    cost: 0.01,
  });
  assert.deepEqual([second.provider, second.model, second.status, second.turns], ["anthropic", "opus", "error", 1]);
  assert.deepEqual([second.tokens.totalTokens, second.tokens.cost], [7, 0.5]);
});

test("details that describe one agent are that agent, and those that name a mode know better than the tool", () => {
  const [one] = read("boost", { agent: "booster", task: "PRIVATE", usage: { input: 500, output: 150 } });
  assert.deepEqual([one.mode, one.label, one.turns], ["boost", "booster", 1]);
  assert.equal(read("subagent", { orchestrationMode: "swarm", agents: [worker("a", { input: 1 })] })[0].mode, "swarm");
  assert.equal(
    read("subagent", { mode: "parallel", results: [worker("a", { input: 1 })] })[0].mode,
    "subagent",
    "a shape is no mode",
  );
  assert.equal(read("subagent", { results: [{ agent: "a", mode: "ultra", exitCode: 1 }] })[0].mode, "ultra");
});

test("an agent's own word on its state counts, then its stop reason and exit code, then the tool's end", () => {
  const status = (fields, end) => read("subagent", { results: [{ agent: "a", ...fields }] }, { status: end })[0].status;
  assert.equal(status({ status: "Succeeded", exitCode: 1 }, "error"), "complete");
  assert.equal(status({ status: "unheard of", stopReason: "aborted" }, "complete"), "interrupted");
  assert.equal(status({ exitCode: 2 }, "complete"), "error");
  assert.equal(status({ exitCode: 0 }, "error"), "error");
  assert.equal(status({}, "running"), "running");
});

test("a tool that is no agent tool has agents only where a usage object or a session proves it", () => {
  assert.deepEqual(read("list_files", { results: [{ name: "a.ts" }, { name: "b.ts" }] }), []);
  assert.deepEqual(read("search_products", { results: [{ name: "kettle", input: 10, output: 5, cost: 5 }] }), []);
  assert.equal(read("run_helpers", { results: [{ name: "h", usage: { input: 10 } }] }).length, 1);
  assert.equal(read("run_helpers", { results: [{ name: "h", sessionFile: "/s/h.jsonl" }] }).length, 1);
  assert.equal(read("subagent", { results: [{ agent: "a", input: 10, output: 5, cost: 0.1 }] })[0].tokens.cost, 0.1);
  assert.deepEqual(read("subagent", { results: [{ usage: "none" }, null, "text"] }), []);
  assert.deepEqual(read("read", { truncated: false }), []);
});

test("the shell tasks of a background tool are no agents, not even stored ones, unless they ran a model", () => {
  const tasks = [{ taskId: "bg_1", name: "npm test", status: "running" }, worker("reviewer", { input: 10, output: 5 })];
  assert.deepEqual(
    read("task_status", { tasks }).map(({ label }) => label),
    ["reviewer"],
  );
  const stored = tasks.map(({ name }, at) => ({
    ...read("task_status", { tasks })[0],
    label: name,
    slot: at + 1,
    tokens: { ...FREE, reasoning: 0, imageOutput: 0, cacheWrite1h: 0, totalTokens: at, cost: 0 },
  }));
  const kept = readChildren({ version: 1, toolCallId: "call-1", toolName: "task_status", children: stored });
  assert.deepEqual(
    kept.children.map(({ label }) => label),
    ["reviewer"],
    "up to 0.0.24 all of them were stored",
  );
});

test("the result of a call counts once, and again only to learn the entry that keeps it", () => {
  const { agents, tool, view } = agentsFixture();
  const details = { steps: [worker("planner", { input: 500, output: 100, cost: 0.01 })] };
  assert.equal(tool("workflow", "call-1", details, { entryId: null }), true);
  assert.equal(tool("workflow", "call-1", details, { entryId: null }), false);
  assert.equal(tool("workflow", "call-1", details, { entryId: "e" }), true);
  assert.equal(tool("workflow", "call-1", details, { entryId: "e" }), false);
  assert.deepEqual([view().totalAgents, view().unattributed.cost], [2, 0.01]);
  agents.tools.beginReply("reply-2");
  tool("workflow", "call-1", details);
  assert.deepEqual(
    [view().totalAgents, view().unattributed.cost],
    [3, 0.02],
    "a provider used the id again for the next reply",
  );
});

test("agents of a nested call are read back as they were stored, also after an id of OpenAI's shape", () => {
  const id = "call_X|fc_Y/1";
  const { agents, tool } = agentsFixture();
  tool(
    "subagent",
    id,
    { results: [{ agent: "runner", usage: { ...FREE, input: 1, output: 10, cost: 1 } }] },
    { entryId: null, usage: { input: 1 } },
  );
  const stored = JSON.parse(JSON.stringify(agents.tools.toStore(id, "subagent")));
  const restored = agentsFixture();
  restored.agents.tools.restoreChildren(stored);
  assert.deepEqual(restored.agents.tools.children, agents.tools.children);
  assert.equal(restored.view().unattributed.cost, 0, "Pi counted it with the result of the call");
  for (const bad of ["call\nX", "call\0Y", "x".repeat(1025)])
    assert.deepEqual(read("subagent", { results: [worker("a", { input: 1 })] }, { toolCallId: bad }), []);
});

test("a stored agent that breaks the format is left out, and the others stay", () => {
  const [child] = read("subagent", { results: [worker("ok", { input: 1 })] });
  const wrong = [
    { key: "another call" },
    { mode: "guessed" },
    { status: "maybe" },
    { slot: -1 },
    { label: "two\nlines" },
    { provider: "x".repeat(257) },
    { sessionFile: "" },
    { exitCode: "0" },
    { tokens: { ...child.tokens, input: -1 } },
  ].map((fields) => ({ ...child, ...fields }));
  const kept = readChildren({
    version: 1,
    toolCallId: "call-1",
    toolName: "subagent",
    children: [...wrong, null, child],
  });
  assert.deepEqual(kept.children, [child]);
  assert.equal(readChildren({ version: 2, toolCallId: "call-1", toolName: "subagent", children: [child] }), undefined);
});

const delegated = (mode, ...results) => ({
  mode,
  agentScope: "user",
  projectAgentsDir: "/private",
  results: results.map((fields) => ({
    agent: "worker",
    model: "fixture/model",
    exitCode: 0,
    task: "PRIVATE TASK",
    messages: [{ role: "assistant", content: [{ type: "text", text: "PRIVATE ANSWER" }] }],
    stderr: "PRIVATE ERROR",
    usage: { input: 30, output: 200, cacheRead: 10, cacheWrite: 4, cost: 0.2, turns: 2, contextTokens: 1000 },
    ...fields,
  })),
});

test("of a subagent's result its numbers are kept, each at its place, and read back the same", () => {
  for (const mode of ["single", "parallel", "chain"]) {
    const kept = delegationOf(
      delegated(mode, {}, { exitCode: null, usage: { input: 5, cost: { total: 0.01, totalFromProvider: true } } }),
      "call_X|fc_Y/1",
      "entry-1",
    );
    assert.deepEqual(
      kept.results.map(({ slot, exitCode, output, cost, costFromProvider }) => [
        slot,
        exitCode,
        output,
        cost,
        costFromProvider,
      ]),
      [
        [1, 0, 200, 0.2, undefined],
        [2, null, null, 0.01, true],
      ],
    );
    assert.doesNotMatch(JSON.stringify(kept), /PRIVATE|private|messages|stderr|contextTokens/);
    assert.deepEqual(readDelegation(JSON.parse(JSON.stringify(kept))), kept);
  }
  const gaps = delegationOf(
    delegated("parallel", { agent: "two words" }, { exitCode: "0" }, { exitCode: undefined }, { exitCode: 1.5 }, {}),
    "c",
    "e",
  );
  assert.deepEqual(
    gaps.results.map(({ slot }) => slot),
    [5],
    "a result that is left out does not move the others",
  );
  for (const [details, call] of [
    [{ ...delegated("single", {}), mode: "swarm" }, "c"],
    [{ results: [] }, "c"],
    [delegated("single"), "c"],
    [delegated("single", {}), "a\nb"],
  ])
    assert.equal(delegationOf(details, call, "e"), undefined);
});

test("a saved delegation fills missing results without charging a named or renumbered worker twice", () => {
  const details = delegated("parallel", { agentId: "first" }, { id: "second", step: 5 }, { agent: "third" });
  const data = delegationOf(details, "call-1", "entry-1");
  const pruned = { ...details, results: [{ agent: "worker", agentId: "first" }, null, details.results[2]] };
  for (const retained of [details, pruned]) {
    const { agents, tool, view } = agentsFixture();
    tool("subagent", "call-1", retained, { entryId: "entry-1" });
    agents.restoreDelegation({ data }, true);
    agents.restoreDelegation({ data }, true);
    const shown = view();
    assert.equal(shown.totalAgents, 4);
    assert.equal(shown.unattributed.input, 90);
    assert.equal(shown.node("first").costUsd, 0.2);
    assert.equal(shown.node(retained === details ? "second" : "worker").costUsd, 0.2);
  }
});

test("kept numbers stand for the details of a result that no longer has them", () => {
  const delegation = delegationOf(delegated("parallel", {}, { agent: "other", exitCode: 1 }), "call-1", "entry-1");
  const { agents, tool, view } = agentsFixture();
  agents.restoreDelegation({ data: delegation }, true);
  assert.equal(view().totalAgents, 1, "its result is on another branch");
  tool("subagent", "call-1", undefined, { entryId: "entry-1" });
  agents.restoreDelegation({ data: delegation }, true);
  agents.restoreDelegation({ data: delegation }, true);
  assert.deepEqual(
    [view().node("worker").status, view().node("other").status, view().unattributed.cost],
    ["complete", "error", 0.4],
  );
  assert.deepEqual(agents.delegations, [delegation]);
  let saves = 0;
  const result = { entryId: "entry-1", toolCallId: "call-1", details: delegated("parallel", {}) };
  assert.equal(
    agents.storeDelegation(result, () => ++saves),
    false,
    "the session has it already",
  );
  assert.equal(
    agents.storeDelegation({ ...result, entryId: "entry-2" }, () => (saves++, false)),
    false,
  );
  assert.equal(
    agents.storeDelegation({ ...result, entryId: "entry-2" }, () => (saves++, true)),
    true,
    "tried again after it could not be saved",
  );
  assert.equal(saves, 2);
});
