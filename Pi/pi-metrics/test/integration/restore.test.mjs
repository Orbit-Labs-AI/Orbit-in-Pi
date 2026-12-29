import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { gunzipSync } from "node:zlib";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { readJson, tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { ENTRY } from "../../src/contract/entries.ts";
import { openEngine } from "../support/engine.mjs";
import { FREE, OPUS, SONNET } from "../support/pricing.mjs";
import { recordOf, REPLY } from "../support/requests.mjs";

const NEON = { input: 2, output: 12, cacheRead: 0.2, cacheWrite: 0 };
const PLAN = "fixture-plan";
const MODELS = [
  {
    provider: "catalog",
    id: "orchard",
    cost: {
      input: 2,
      output: 10,
      cacheRead: 1,
      cacheWrite: 3,
      tiers: [{ inputTokensAbove: 5000, input: 4, output: 20, cacheRead: 2, cacheWrite: 6 }],
    },
  },
  { provider: "catalog", id: "meadow", cost: { input: 5, output: 15, cacheRead: 1, cacheWrite: 5 } },
  { provider: PLAN, id: "orchard", cost: FREE },
  { provider: PLAN, id: "meadow", cost: FREE },
  { provider: "google", id: "gemini-4-neon", cost: NEON },
  { provider: "antigravity", id: "gemini-4-neon", cost: FREE },
  { provider: "anthropic", id: "claude-opus-5-5", cost: OPUS },
  { provider: "anthropic", id: "claude-sonnet-5-5", cost: SONNET },
  { provider: "google-decisions", id: "gemini-decision-1", cost: { ...FREE, input: 0.1 } },
];
const REGISTRY = {
  isUsingOAuth: (model) => model?.provider === PLAN,
  getProvider: (provider) => (provider === PLAN ? { auth: { oauth: { isSubscription: true } } } : undefined),
};

const fixture = (name) => new URL(`../support/fixtures/${name}`, import.meta.url);

/** Pi reads the synthetic session through its own session manager. */
function fromFixture(t, name, id) {
  const file = join(tempDir(t), "session.jsonl");
  const [header, ...entries] = gunzipSync(readFileSync(fixture(`${name}.jsonl.gz`)))
    .toString("utf8")
    .split("\n");
  writeFileSync(file, [JSON.stringify({ ...JSON.parse(header), id }), ...entries].join("\n"));
  const context = { model: undefined, getContextUsage: () => undefined };
  return openEngine(t, { sessionManager: SessionManager.open(file), models: MODELS, registry: REGISTRY, context });
}

const TURN =
  "turnIndex entryId role provider model stopReason tokens costUsd ttftMs streamMs effTps cacheStatus toolCount isHarnessInjected".split(
    " ",
  );
const POINT = "stepIndex entryId costUsd cacheRead freshInput cacheWrite output ttftMs effTps cacheStatus model".split(
  " ",
);
const pick = (value, ...keys) => Object.fromEntries(keys.flatMap((key) => (key in value ? [[key, value[key]]] : [])));
const rounded = (value) => {
  if (Array.isArray(value)) return value.map(rounded);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, rounded(item)]));
  return typeof value === "number" ? Math.round(value * 1e9) / 1e9 : value;
};

/** Everything that is read back, as the first release with a golden file named it. */
function readBack({ engine, view }) {
  const { requests, agents, usage } = engine.session;
  const { count, covered, ttft, runCount, runTtft, errors, cache, latest, latestRun, retainedRate } = requests;
  const { misses, ...cacheHealth } = view.telemetry.cacheHealth;
  const { nativeTotals, unattributedChildTotals, grandTotals, perModel, latency, httpErrors } = view.telemetry;
  const row =
    (...keys) =>
    (item) =>
      keys.map((key) => item[key]);
  return rounded({
    summary: {
      requests: count,
      measuredRequests: covered.requests,
      meanTtftMs: ttft.value,
      outputTps: covered.rate,
      runCount,
      meanRunTtftMs: runTtft.value,
      totals: pick(usage.native, "input", "output", "cacheRead", "cacheWrite", "cost", "equivalentCost"),
      unattributedChildCost: agents.unattributed.cost,
      grandCost: engine.grandTotals.cost,
      hit: cache.latestHit,
      errors: [...errors],
      agentRequests: agents.observations.requests.length,
      delegations: new Set(
        agents.tools.children
          .filter((child) => child.toolName === "subagent" && child.toolResultEntryId)
          .map((child) => child.toolResultEntryId),
      ).size,
      rejected: agents.observations.rejected,
    },
    native: nativeTotals,
    unattributed: unattributedChildTotals,
    grand: grandTotals,
    perModel,
    cacheHealth: {
      ...cacheHealth,
      evictions: misses.eviction,
      partialMisses: misses.partial,
      idleExpiries: misses.idle_ttl,
      modelSwitches: misses.model_switch,
    },
    latency,
    httpErrors,
    turns: view.turns.map(row(...TURN)),
    points: view.trajectory.points.map(row(...POINT)),
    events: view.trajectory.events.map(row("kind", "label", "stepIndex")),
    codemode: view.codemode.executions.map((run) => [
      ...row(
        "callId",
        "wallMs",
        "totalWorkMs",
        "peakConcurrency",
        "status",
        "toolCount",
        "modelCallCount",
        "costUsd",
      )(run),
      run.spans.length,
    ]),
    agents: {
      ...pick(view.agents, "totalAgents", "activeAgents"),
      byMode: view.agents.byMode.map(row("mode", "agents", "active", "failed", "turns", "costUsd", "nativeIncluded")),
      nodes: view.agents.nodes.map(({ tokens, nativeIncluded, ...node }) => [
        ...row("agentKey", "parentAgentKey", "mode", "status")(node),
        ...row("input", "output", "cost")(tokens),
        nativeIncluded,
      ]),
    },
    latest: [
      latest?.reply ?? null,
      latestRun?.run ?? null,
      latestRun?.state ?? null,
      latestRun?.effectiveTps ?? null,
      retainedRate,
    ],
  });
}

test("restores the 0.0.21 schema", (t) => {
  assert.deepEqual(
    readBack(fromFixture(t, "session-0.0.21", "fixture-session")),
    readJson(fixture("session-0.0.21.golden.json")),
  );
});

test("a session with the formats of every release is read back to the last figure", (t) => {
  assert.deepEqual(
    readBack(fromFixture(t, "session-mixed", "mixed-session")),
    readJson(fixture("session-mixed.golden.json")),
  );
});

const older = (id) => ({
  schemaVersion: 2,
  messageEntryId: id,
  runId: "r",
  stopReason: "stop",
  ttftMs: 800,
  streamMs: 2000,
  usage: { output: 100, reasoning: 40 },
});

test("a legacy timing without reasoning metadata keeps its rate on restore", (t) => {
  const s = openEngine(t);
  for (const charactersByKind of [null, undefined]) {
    const id = s.reply("answer", { output: 100 });
    s.sm.appendCustomEntry(ENTRY.requestV2, { ...older(id), charactersByKind });
  }
  s.engine.restore(s.ctx);
  const { coveredRequests, effTps, retainedEffTps } = s.view.telemetry.latency;
  assert.deepEqual([coveredRequests, effTps, retainedEffTps], [2, 50, 50]);
});

test("a malformed activity on a first-schema record cannot stop restore", (t) => {
  const s = openEngine(t);
  const id = s.reply("answer", { output: 100 });
  const record = older(id);
  s.sm.appendCustomEntry(ENTRY.requestV1, { ...record, schemaVersion: 1, run: {} });
  s.engine.restore(s.ctx);
  assert.equal(s.view.telemetry.latency.totalRequests, 0);
  assert.equal(s.view.telemetry.nativeTotals.output, 100);
});

test("invalid reasoning counts and overflowing rates cannot enter restored throughput", (t) => {
  const s = openEngine(t);
  for (const fields of [
    { hiddenReasoningTokens: 120 },
    { hiddenReasoningTokens: 41 },
    { hiddenReasoningTokens: -1 },
    { hiddenReasoningTokens: "bad" },
    { hiddenReasoningTokens: undefined, charactersByKind: { thinking: "bad" } },
    { streamMs: Number.MIN_VALUE },
  ]) {
    const id = s.reply("answer", { output: 100 });
    s.sm.appendCustomEntry(ENTRY.requestV2, { ...older(id), ...fields });
  }
  s.engine.restore(s.ctx);
  const { coveredRequests, effTps, retainedEffTps } = s.view.telemetry.latency;
  assert.deepEqual([coveredRequests, effTps, retainedEffTps], [0, null, null]);
  for (const point of s.view.trajectory.points) assert.equal(point.effTps, null);
});

test("the steps of a resumed session have their times, and its errors stand where they happened", (t) => {
  const s = openEngine(t);
  s.sm.appendCustomEntry(ENTRY.trace, { kind: "provider_http_error", status: 429 });
  for (const stopReason of ["error", "aborted", "stop", "stop"]) {
    const id = s.reply("", { input: 200, output: 100, cacheRead: 300, cacheWrite: 20 }, { stopReason });
    s.sm.appendCustomEntry(ENTRY.request, recordOf(REPLY, { id, stopReason }));
  }
  s.engine.restore(s.ctx);
  const { points, events } = s.view.trajectory;
  assert.deepEqual(
    points.map(({ ttftMs }) => ttftMs),
    [800, 800, 800, 800],
  );
  assert.deepEqual(
    events.map(({ kind, stepIndex }) => [kind, stepIndex]),
    [
      ["retry_http", 0],
      ["error", 0],
      ["abort", 1],
    ],
  );
});

test("an entry that was read as it came makes the same figures as one read back", (t) => {
  const live = openEngine(t);
  live.user("question");
  const first = live.reply([{ type: "toolCall", id: "c", name: "subagent", arguments: {} }], {
    input: 900,
    output: 50,
  });
  live.result("c", "subagent", {
    details: { mode: "single", results: [{ agent: "a", exitCode: 0, usage: { ...FREE, input: 5, cost: 0.1 } }] },
  });
  live.engine.sync(live.ctx);
  live.sm.appendModelChange("anthropic", "claude-opus-5-5");
  live.reply("done", { input: 100, output: 10, cacheRead: 800 }, { model: "claude-opus-5-5" });
  live.sm.appendCompaction("summary", first, 910);
  live.sm.appendCustomMessageEntry("note", "from an extension", true);
  live.reply("again", { input: 200, output: 10 });
  const figures = ({ telemetry, agents, turns, trajectory }) => ({ telemetry, agents, turns, trajectory });
  const before = structuredClone(figures(live.view));
  live.engine.restore(live.ctx);
  assert.deepEqual(figures(live.view), before);
});

test("going through the session tree keeps none of the states it leaves in memory", async (t) => {
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc");
  const s = openEngine(t);
  s.user("question");
  s.reply("answer", { input: 10 });
  const left = [];
  for (let n = 0; n < 20; n++) {
    left.push(new WeakRef(s.engine.session), new WeakRef(s.engine.session.agents.observations));
    s.engine.restore(s.ctx);
  }
  for (let n = 0; n < 6; n++) {
    await turn();
    collect();
  }
  assert.equal(left.filter((state) => state.deref()).length, 0);
});
