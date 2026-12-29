import assert from "node:assert/strict";
import test from "node:test";
import { readObservation } from "../../src/kit/metrics/observation.ts";
import { agentsFixture, reportV2 } from "../support/agents.mjs";
import { catalogOf, close } from "../support/pricing.mjs";

const NEON = { input: 2, output: 12, cacheRead: 0.5, cacheWrite: 2 };

/** Who runs a step in each way Antigravity works, and the names it reports, as Pi Antigravity sends them. */
const AGENTS = [
  ["swarm", "antigravity-swarm", "worker-a", "coordinator", "Swarm"],
  ["boost", "antigravity-boost", "boost-1", null, "Boost"],
  ["teamwork", "antigravity-teamwork", "reviewer", "lead", "Teamwork"],
  ["orchestrator", "antigravity-orchestrator", "planner", null, "Orchestrator"],
  ["orchestrator", "antigravity-orchestrator", "executor-1", "planner", "Orchestrator"],
  ["subagent", "antigravity-subagent", "researcher", null, "Subagents"],
  ["workflow", "antigravity-workflow", "stage-build", null, "Workflow"],
  ["background", "antigravity", "out-of-turn", null, "Background"],
];

/** What each of them reports of its step; its server tells no price. */
const STEP = {
  provider: "antigravity",
  model: "gemini-4-neon",
  toolCallId: null,
  inputTokens: 1000,
  cacheReadTokens: 4000,
  cacheWriteTokens: 0,
  cacheWrite1hTokens: 0,
  costUsd: null,
};

test("the agents of every way Antigravity works have a row under its name, at the price of its model", () => {
  const { report, view } = agentsFixture({ catalog: catalogOf({ "google/gemini-4-neon": NEON }) });
  for (const [mode, source, agentId, parentAgentId] of AGENTS) {
    const sent = reportV2({
      ...STEP,
      mode,
      source,
      agentId,
      parentAgentId,
      requestId: `conv-${agentId}:1`,
      childSessionId: `conv-${agentId}`,
    });
    assert.ok(readObservation(sent), `${source}/${agentId}`);
    report(sent);
  }
  const price = (1000 * 2 + 200 * 12 + 4000 * 0.5) / 1e6;
  const shown = view();
  for (const [mode, , , , label] of AGENTS) {
    const agents = AGENTS.filter(([other]) => other === mode).length;
    const row = shown.mode(mode);
    assert.deepEqual([row.label, row.agents], [label, agents]);
    close(row.costUsd, price * agents, mode);
    close(row.equivalentCost, price * agents, mode);
  }
  close(shown.unattributed.cost, price * AGENTS.length);
  close(shown.unattributed.equivalentCost, price * AGENTS.length);
  const parent = shown.nodes.find(({ agentId }) => agentId === "planner").agentKey;
  assert.equal(shown.node("executor-1").parentAgentKey, parent);
});
