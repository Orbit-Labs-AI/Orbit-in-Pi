import { Agents } from "../../src/agents/agents.ts";
import { chargeFor } from "../../src/usage/cost.ts";
import { emptyTotals } from "../../src/usage/totals.ts";
import { catalogOf, FREE, tokens } from "./pricing.mjs";

export const REPLY_ID = "reply-1";
export const SESSION_ID = "parent-session";

/** A finished request as the first contract reports it. */
export const report = (overrides = {}) => ({
  version: 1,
  source: "fixture",
  agentId: "worker-1",
  requestId: "request-1",
  sequence: 2,
  sessionId: SESSION_ID,
  anchorId: REPLY_ID,
  toolCallId: "call-1",
  provider: "fixture",
  model: "model",
  state: "complete",
  timingBasis: "external_request_start",
  elapsedMs: 30_000,
  ttftMs: 20_000,
  responseMs: 25_000,
  outputTokens: 200,
  reasoningTokens: 150,
  stopReason: "stop",
  ...overrides,
});

/** The same as the second contract reports it, with all its usage. */
export const reportV2 = (overrides = {}) => ({
  ...report(),
  version: 2,
  mode: "swarm",
  parentAgentId: null,
  childSessionId: null,
  childSessionFile: null,
  inputTokens: 1000,
  cacheReadTokens: 8000,
  cacheWriteTokens: 500,
  cacheWrite1hTokens: 200,
  imageOutputTokens: 0,
  costUsd: 0.04,
  contextTokens: 9500,
  contextWindow: 1_000_000,
  ...overrides,
});

const PENDING = {
  elapsedMs: 0,
  ttftMs: null,
  responseMs: null,
  outputTokens: null,
  reasoningTokens: null,
  stopReason: null,
};
const UNCOUNTED = {
  inputTokens: null,
  cacheReadTokens: null,
  cacheWriteTokens: null,
  cacheWrite1hTokens: null,
  imageOutputTokens: null,
  costUsd: null,
};

/** The same request at its start. */
export const started = (final, overrides = {}) => ({
  ...final,
  ...PENDING,
  ...(final.version === 2 ? UNCOUNTED : {}),
  sequence: 0,
  state: "running",
  ...overrides,
});

/** The agents of one session, told of them the way the engine is. */
export function agentsFixture({ catalog = catalogOf([]), sessionFile, linked = [], translator, previous } = {}) {
  const agents = new Agents({
    catalog,
    sessionId: SESSION_ID,
    sessionFile,
    linked: { version: 0, agents: linked },
    translator: translator ?? { version: 0, summary: { attempts: 0, reported: 0, unreported: 0, totals: null } },
    previous,
  });
  agents.tools.beginReply(REPLY_ID);
  let results = 0;
  const main = {
    status: "complete",
    provider: "p",
    model: "m",
    turns: 1,
    requests: 1,
    ttftMs: null,
    effTps: null,
    tokens: emptyTotals(),
  };
  return {
    agents,
    /** A tool that ended, with these details and this usage of its own. */
    tool(toolName, toolCallId, details, { usage, entryId = `result-${++results}`, isError = false } = {}) {
      const totals = usage && chargeFor(tokens(usage), undefined, catalog).totals;
      return agents.tools.finish({ entryId, toolCallId, toolName, details, totals, isError });
    },
    /** Usage an extension reported with pi.appendUsage. */
    usage(kind, usage, fields = {}) {
      const item = { kind, provider: "fixture", model: "model", ...fields };
      agents.tools.report(item, chargeFor(tokens(usage), item, catalog).totals, true);
    },
    report: (value, save = () => true) =>
      agents.observations.receive(value, { sessionId: SESSION_ID, branch: new Set([REPLY_ID, "other"]), save }),
    /** What the dashboard shows of them. */
    view() {
      const { nodes, byMode, ...rest } = agents.overview(main);
      return {
        ...rest,
        nodes,
        node: (agentId) => nodes.find((node) => node.agentId === agentId),
        mode: (name) => byMode.find(({ mode }) => mode === name),
        modes: byMode.map(({ mode }) => mode),
        unattributed: agents.unattributed,
      };
    },
  };
}

export const worker = (name, usage, more = {}) => ({ name, usage: { ...FREE, ...usage }, ...more });
