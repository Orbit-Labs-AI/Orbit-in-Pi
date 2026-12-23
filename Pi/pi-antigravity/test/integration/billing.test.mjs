import assert from "node:assert/strict";
import test from "node:test";
import { answer, compaction, FAILED } from "../support/agy-data.mjs";
import { says } from "../support/agy.mjs";
import { ACCOUNT, PiWithAgy } from "../support/pi.mjs";

const NEON = { slug: "gemini-4-neon", label: "Gemini Neon (High)" };
const WORKER = { slug: "gemini-flash-worker-agy", label: "Gemini 4 Hydrogen (Orchestrator)", model: 1669 };
const callEcho = (tokens) => ({ name: "codemode", arguments: { code: "return 'ran';" }, tokens });
const counts = ({ usage }) => [usage.input, usage.output, usage.cacheRead, usage.reasoning];

test("each reply is billed for the steps AGY took for it, with their model, cost and times", async (t) => {
  const pi = await PiWithAgy.start(t, {
    scenario: {
      prompts: [
        {
          callTools: [
            callEcho({
              ...NEON,
              input: 1500,
              output: 320,
              reasoning: 220,
              cacheRead: 8000,
              ttftMs: 12_000,
              streamMs: 3000.5,
            }),
          ],
          updates: [says("Done.")],
          tokens: [
            { ...NEON, input: 600, output: 180, reasoning: 80, cacheRead: 9800, ttftMs: 4200.25, streamMs: 1500.25 },
            { ...NEON, input: 100, output: 20, cacheRead: 9900, ttftMs: 900, streamMs: 2000.5 },
          ],
        },
      ],
    },
  });
  await pi.ask("go");
  const [parked, final] = pi.replies;
  assert.deepEqual(counts(parked), [1500, 320, 8000, 220]);
  assert.deepEqual(counts(final), [700, 200, 19_700, 80]);
  assert.equal(parked.usage.totalTokens, 9820, "how full the context is");
  assert.equal(final.usage.totalTokens, 10_020, "after the last step, not a sum");
  assert.deepEqual(parked.providerTiming, { ttftMs: 12_000, streamMs: 3000.5 });
  assert.equal(parked.durationMs, 15_001);
  assert.deepEqual(
    final.providerTiming,
    { ttftMs: 4200.25, streamMs: 3500.75 },
    "the first wait, and all of the streaming",
  );
  assert.equal(parked.responseModel, undefined, "it is the model Pi asked for");
  const { cost } = parked.usage;
  assert.ok(Math.abs(cost.total - (1500 * 3 + 320 * 15 + 8000 * 0.15) / 1e6) < 1e-9);
  assert.equal(cost.totalFromProvider, false);
  assert.deepEqual(
    [parked, final].map(({ orbitUsage }) => orbitUsage.kind),
    ["exact", "exact"],
  );
});

test("an Orchestrator's reply names what its planner and its executor used, and they add up to the reply", async (t) => {
  const pi = await PiWithAgy.start(t, {
    model: `${ACCOUNT}/gemini-pro-orchestrator-neon`,
    scenario: {
      prompts: [
        {
          updates: [says("Planned and done.")],
          tokens: [
            { ...NEON, input: 2000, output: 300, reasoning: 200, cacheRead: 10_000 },
            { ...WORKER, input: 1000, output: 400, reasoning: 100, cacheRead: 5000 },
          ],
        },
      ],
    },
  });
  await pi.ask("build it");
  const [reply] = pi.replies;
  assert.equal(reply.responseModel, "gemini-4-hydrogen");
  assert.deepEqual(
    reply.orbitUsage.parts.map(({ costUsd: _cost, ...part }) => part),
    [
      {
        provider: ACCOUNT,
        model: "gemini-4-neon",
        role: "planner",
        input: 2000,
        output: 300,
        cacheRead: 10_000,
        cacheWrite: 0,
        reasoning: 200,
      },
      {
        provider: ACCOUNT,
        model: "gemini-4-hydrogen",
        role: "executor",
        input: 1000,
        output: 400,
        cacheRead: 5000,
        cacheWrite: 0,
        reasoning: 100,
      },
    ],
  );
  const cost = reply.orbitUsage.parts.reduce((sum, { costUsd }) => sum + costUsd, 0);
  assert.ok(Math.abs(cost - reply.usage.cost.total) < 1e-8);
  assert.equal(
    pi.agy.requests("session/set_config_option").some(({ configId }) => configId === "thought_level"),
    false,
  );
});

test("steps AGY stores a moment after the turn are waited for, and billed exactly", async (t) => {
  const pi = await PiWithAgy.start(t, {
    scenario: {
      prompts: [
        {
          updates: [says("Done.")],
          usage: { inputTokens: 900, outputTokens: 60, totalTokens: 1060, cachedReadTokens: 100 },
          tokens: { ...NEON, input: 900, output: 60, cacheRead: 100, ttftMs: 1200, streamMs: 300 },
          lateMs: 200,
        },
      ],
    },
  });
  await pi.ask("go");
  assert.deepEqual(counts(pi.replies[0]), [900, 60, 100, 0]);
  assert.deepEqual(pi.replies[0].providerTiming, { ttftMs: 1200, streamMs: 300 }, "which AGY's own count lacks");
  assert.equal(pi.binding().fallbackBilled, undefined);
});

test("without AGY's database, its own count of the turn is billed", async (t) => {
  const usage = { inputTokens: 1400, outputTokens: 350, totalTokens: 9750, cachedReadTokens: 8000, thoughtTokens: 180 };
  const pi = await PiWithAgy.start(t, {
    scenario: { database: false, prompts: [{ updates: [says("Done.")], usage }] },
  });
  await pi.ask("go");
  assert.deepEqual(counts(pi.replies[0]), [1400, 350, 8000, 180]);
  assert.ok(pi.replies[0].usage.cost.total > 0);
});

test("a reply that waits for a tool before AGY has stored its step only says how full the context is", async (t) => {
  const pi = await PiWithAgy.start(t, {
    scenario: {
      database: false,
      prompts: [
        {
          first: [{ sessionUpdate: "usage_update", used: 52_000, size: 1_000_000 }],
          callTools: [callEcho()],
          updates: [says("Done.")],
        },
      ],
    },
  });
  await pi.ask("go");
  const [{ usage, orbitUsage }] = pi.replies;
  assert.deepEqual([usage.input, usage.totalTokens, usage.cost.total], [52_000, 52_000, 0]);
  assert.equal(orbitUsage.kind, "synthetic", "Pi Metrics counts it as no usage");
  assert.equal(pi.session.model.contextWindow, 1_000_000, "the window AGY has for the conversation");
  assert.equal(pi.binding().lastContextWindow, 1_000_000);
});

test("a step AGY left unfinished holds back none of the later ones, and is not billed", async (t) => {
  const pi = await PiWithAgy.start(t, {
    scenario: {
      prompts: [
        { updates: [says("One.")], tokens: { input: 700 } },
        { updates: [says("Two.")], tokens: [{ input: 40, status: FAILED }, { input: 300 }] },
      ],
    },
  });
  await pi.ask("one");
  await pi.ask("two");
  assert.deepEqual(
    pi.replies.map(({ usage }) => usage.input),
    [700, 340],
  );
});

test("what AGY used outside of any reply goes to Pi Metrics, once, and to no reply", async (t) => {
  const pi = await PiWithAgy.start(t, { scenario: { prompts: [{ updates: [says("One.")], tokens: { input: 700 } }] } });
  const observed = pi.metrics();
  await pi.ask("one");
  const { strictSessionId: id } = pi.binding();
  pi.data().write(id, compaction({ ...NEON, input: 5000 }), answer({ ...NEON, input: 90, output: 9 }));
  await pi.ask("two");
  assert.deepEqual(
    observed.map(({ inputTokens, mode, sessionId, childSessionId }) => [inputTokens, mode, sessionId, childSessionId]),
    [
      [5000, "background", pi.sessionId, id],
      [90, "background", pi.sessionId, id],
    ],
  );
  const branch = pi.session.sessionManager.getBranch().map((entry) => entry.id);
  assert.ok(observed.every(({ anchorId }) => branch.includes(anchorId)));
  assert.deepEqual(
    pi.replies.map(({ usage }) => usage.input),
    [700, 100],
  );
});

test("a request beside the session is billed step by step, and leaves no trace in AGY's processes", async (t) => {
  const pi = await PiWithAgy.start(t, { scenario: { prompts: [{ updates: [says("Side.")], tokens: { input: 55 } }] } });
  const { modelRuntime, model } = pi.session;
  const context = { systemPrompt: "Summarize.", messages: [{ role: "user", content: "short", timestamp: 1 }] };
  const answer = await modelRuntime.completeSimple(model, context, { sessionId: pi.sessionId, cacheRetention: "none" });
  assert.equal(answer.usage.input, 55);
  await pi.asked("session/close");
  await pi.ask("the session itself");
  const [beside, own] = pi.agy.requests("session/prompt");
  assert.notEqual(own.sessionId, beside.sessionId);
  assert.deepEqual(Object.keys(pi.bindings), [`${pi.sessionId}::${ACCOUNT}`], "nothing is remembered of it");
});
