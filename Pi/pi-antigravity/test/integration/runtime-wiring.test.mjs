import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { recordingContext, recordingPi } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { setEnv, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import antigravity from "../../src/extension.ts";
import { MockAgy } from "../support/agy.mjs";

const KEPT = Symbol.for("orbit.pi-antigravity.runtime");
const first = { provider: "antigravity-1", id: "gemini-4-neon" };
const second = { ...first, provider: "antigravity-2" };
const other = { provider: "other", id: "another-model" };

async function installed(t) {
  const home = tempDir(t);
  const list = [first, second].map(({ provider }) => ({ id: provider }));
  const agent = writeFiles(join(home, "agent"), { "pi-antigravity/config.json": { accounts: { list } } });
  setEnv(t, { HOME: home, PI_CODING_AGENT_DIR: agent, AGY_BIN: new MockAgy(t).binary });
  const selected = [];
  const api = recordingPi({
    setModel: async (model) => {
      selected.push(model);
      return true;
    },
  });
  const { ctx } = recordingContext(home, {
    model: first,
    modelRegistry: { getAvailable: () => [other, second] },
    getSystemPrompt: () => "Pi's prompt",
    hasPendingMessages: () => false,
    getContextUsage: () => ({ contextWindow: 100_000 }),
  });
  await antigravity(api.pi);
  const emit = (name, details, context = ctx) => api.emit(name, { type: name, ...details }, context);
  t.after(async () => {
    if (globalThis[KEPT]) await emit("session_shutdown", { reason: "quit" });
  });
  await emit("session_start", { reason: "startup" });
  const runtime = globalThis[KEPT].runtime;
  const command = (args, context = ctx) => api.commands.get("agy").handler(args, context);
  const id = ctx.sessionManager.getSessionId();
  return { ...api, emit, command, ctx, runtime, selected, id, key: `${id}::${first.provider}` };
}

test("startup uses tools activated by later handlers, giving them to the bridge before warming a carrier", async (t) => {
  const { pi, emit, runtime, key } = await installed(t);
  const events = [];
  const tools = ["codemode", "artifact"].map((name) => ({
    name,
    description: name,
    parameters: { type: "object" },
    exposure: "model-only",
  }));
  pi.getAllTools = () => tools;
  const setTools = runtime.bridge.setSessionTools.bind(runtime.bridge);
  runtime.bridge.setSessionTools = (id, selected) => {
    events.push("bridge");
    setTools(id, selected);
  };
  runtime.pool.prewarm = async (_account, _cwd, prompt, standby) => {
    events.push([prompt.systemPrompt, prompt.bridgeTools.map(({ name }) => name), standby]);
  };
  await setImmediate();
  assert.deepEqual(events, [], "an empty tool list starts nothing");
  pi.on("session_start", () => {
    pi.getActiveTools = () => tools.map(({ name }) => name);
  });
  await emit("session_start", { reason: "startup" });
  await setImmediate();
  const started = ["bridge", ["Pi's prompt", ["codemode", "artifact"], false]];
  assert.deepEqual(events, started);
  runtime.store.patch(key, { strictSessionId: "open" });
  await emit("session_start", { reason: "resume" });
  await setImmediate();
  assert.deepEqual(events, [...started, ...started]);
  runtime.settings.set("acp.profile", "orchestration");
  await emit("session_start", { reason: "startup" });
  await setImmediate();
  assert.equal(events.length, 4, "orchestration needs no carrier");
});

test("only a busy AGY receives a steer, and a failed delivery stays with Pi", async (t) => {
  const { runtime, ctx, emit, messages } = await installed(t);
  const steer = t.mock.method(runtime.turns, "steer", async () => ({ delivered: false }));
  const busy = { ...ctx, isIdle: () => false };
  for (const context of [ctx, { ...busy, model: other }, busy]) {
    const action = await emit("input", { text: "focus", streamingBehavior: "steer" }, context);
    assert.deepEqual(action, { action: "continue" });
  }
  assert.equal(steer.mock.callCount(), 1);
  assert.deepEqual(messages, []);
});

/** How the plugin hands a command to Pi: should a run have begun just then, it comes back as input instead of failing. */
const handed = (text) => ({
  content: [{ type: "text", text }],
  options: { expandPromptTemplates: false, deliverAs: "followUp" },
});

test("Swarm tasks that begin with the name of a view are tasks, and a command needs no topic", async (t) => {
  const { command, userMessages } = await installed(t);
  for (const task of ["board game engine", "web scraper", "status of build pipeline", "close all stale issues"]) {
    await command(`swarm ${task}`);
    assert.deepEqual(userMessages.shift(), handed(`/swarm ${task}`));
  }
  await command("grill-me");
  assert.deepEqual(userMessages, [handed("/grill-me")]);
});

test("a command given on another model waits until Pi settles and selects an available account, not a signed-out one", async (t) => {
  const { ctx, command, emit, selected, userMessages } = await installed(t);
  const elsewhere = { ...ctx, model: other };
  await command("swarm refactor", { ...elsewhere, isIdle: () => false });
  await emit("agent_end", { messages: [] }, elsewhere);
  assert.deepEqual([selected, userMessages], [[], []]);
  await emit("agent_settled", { aborted: false }, elsewhere);
  assert.deepEqual([selected, userMessages], [[second], [handed("/swarm refactor")]]);
});

for (const reason of ["abort", "tree"])
  test(`a queued command and an unanswered question do not survive ${reason}`, async (t) => {
    const { ctx, command, runtime, emit, id, key, selected, userMessages } = await installed(t);
    const busy = { ...ctx, model: other, isIdle: () => false };
    await command("boost later", busy);
    runtime.questions.add(id, [{ question: "What now?", options: ["go"] }], second);
    const ask = t.mock.method(ctx.ui, "custom", async () => undefined);
    if (reason === "tree") {
      runtime.store.patch(key, {
        activeProfile: "orchestration",
        strictSessionId: "strict",
        orchSessionId: "old",
        activeSwarmConvId: "old",
        lastSwarmConvId: "old",
        lastSyncedCount: 6,
      });
      await emit("session_tree", { oldLeafId: "a", newLeafId: "a" });
      assert.equal(runtime.store.get(key).strictSessionId, "strict");
      await emit("session_tree", { oldLeafId: "a", newLeafId: "b" });
      const binding = runtime.store.get(key);
      assert.deepEqual(
        [binding.strictSessionId, binding.orchSessionId, binding.activeSwarmConvId],
        [undefined, undefined, undefined],
      );
      assert.deepEqual([binding.lastSwarmConvId, binding.lastSyncedCount], ["old", 0]);
    } else await emit("agent_settled", { aborted: true });
    await emit("agent_settled", { aborted: false });
    assert.deepEqual([selected, userMessages], [[], []]);
    assert.equal(ask.mock.callCount(), 0);
  });

test("a switch to another provider clears the widget, and display-only tool entries are redacted before Pi stores them", async (t) => {
  const { emit, ctx, runtime, entries, id } = await installed(t);
  const drawn = t.mock.method(ctx.ui, "setWidget");
  runtime.widget.showCommand("swarm");
  assert.ok(drawn.mock.calls.at(-1).arguments[1].length);
  await emit("model_select", { model: other, source: "set" });
  assert.equal(drawn.mock.calls.at(-1).arguments[1], undefined);
  runtime.display.show(id, {
    kind: "tool_call",
    status: "completed",
    name: "test",
    output: "Bearer synthetic-test-diagnostic-1234",
  });
  await emit("turn_start");
  assert.match(entries.at(-1).data.output, /REDACTED/);
  assert.doesNotMatch(JSON.stringify(entries), /synthetic-test-diagnostic/);
});

test("overflow protection never blocks a retry, a manual or threshold compaction, or another provider", async (t) => {
  const { emit } = await installed(t);
  for (const [reason, willRetry, provider] of [
    ["overflow", true, first.provider],
    ["manual", false, first.provider],
    ["threshold", false, first.provider],
    ["overflow", false, other.provider],
  ]) {
    const fileOps = { edited: new Set(), written: new Set(), read: new Set() };
    const result = await emit("session_before_compact", {
      reason,
      willRetry,
      branchEntries: [
        { type: "message", message: { role: "assistant", provider, usage: { input: 150_000, cacheRead: 0 } } },
      ],
      preparation: { tokensBefore: 10_000, settings: { reserveTokens: 1_000 }, fileOps },
    });
    assert.equal(result, undefined);
  }
});

test("compaction keeps a coordinator still writing its report, but not an idle one", async (t) => {
  const { emit, runtime, key } = await installed(t);
  let busy = true;
  runtime.pool.orchestrationBusy = () => busy;
  runtime.store.patch(key, {
    activeProfile: "orchestration",
    orchSessionId: "coordinator",
    lastSwarmConvId: "coordinator",
    syncedByProfile: { orchestration: { count: 9 }, strict: { count: 4 } },
    lastTelemetryStepIdx: { coordinator: 31 },
  });
  await emit("session_compact");
  const kept = runtime.store.get(key);
  assert.equal(kept.orchSessionId, "coordinator");
  assert.equal(kept.lastTelemetryStepIdx.coordinator, 31);
  assert.deepEqual(kept.syncedByProfile, { strict: { count: 0 }, orchestration: { count: 0 } });
  busy = false;
  await emit("session_compact");
  const { orchSessionId, lastSwarmConvId } = runtime.store.get(key);
  assert.deepEqual([orchSessionId, lastSwarmConvId], [undefined, "coordinator"], "its board can still be opened");
});

test("agent end cancels the active turn and fails pending calls; a stale pane cannot block shutdown", async (t) => {
  const { emit, runtime, id } = await installed(t);
  const cancel = t.mock.fn(async () => {});
  t.mock.method(runtime.pool, "activeTurn", () => ({ cancel }));
  const fail = t.mock.method(runtime.bridge, "failPendingCalls");
  await emit("agent_end", { messages: [] });
  assert.equal(cancel.mock.callCount(), 1);
  assert.deepEqual(fail.mock.calls[0].arguments, ["Pi agent turn ended", id]);
  await runtime.bridge.ready();
  assert.ok(runtime.bridge.endpoint);
  const pool = t.mock.method(runtime.pool, "dispose");
  runtime.panes.closeAll = async () => {
    throw new Error("stale pane");
  };
  await emit("session_shutdown", { reason: "quit" });
  assert.equal(pool.mock.callCount(), 1);
  assert.equal(runtime.bridge.endpoint, undefined);
  assert.equal(globalThis[KEPT], undefined);
});
