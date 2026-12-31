import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { setEnv, tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { Account } from "../../src/accounts/account.ts";
import { AgyCli } from "../../src/agy/cli.ts";
import { isRunning } from "../../src/kit/programs.ts";
import { AcpPool } from "../../src/pool/pool.ts";
import { AgySettings } from "../../src/settings.ts";
import { MockAgy, says } from "../support/agy.mjs";

const ONE = "antigravity-1";
const TWO = "antigravity-2";
const HOLD = { updates: [says("working")], hold: true };

/** The pool on its own, for what takes several turns at once or a home that moves. */
function pool(t, { scenario = {}, ...options } = {}) {
  const agentDir = tempDir(t);
  setEnv(t, { PI_CODING_AGENT_DIR: agentDir, HOME: agentDir });
  const agy = new MockAgy(t, scenario);
  const homes = new Map();
  const accounts = {
    ids: [ONE, TWO],
    find: (id) =>
      accounts.ids.includes(id)
        ? new Account({ id, label: id, ...(homes.has(id) ? { home: homes.get(id) } : {}) }, 0, agentDir)
        : undefined,
  };
  const events = [];
  const agents = { seenAt: 0 };
  const note =
    (name) =>
    (...args) =>
      void events.push([name, ...args.slice(1)]);
  const instance = new AcpPool({
    settings: new AgySettings(agentDir),
    accounts,
    cli: new AgyCli({ get: () => agy.binary }),
    bridge: { ready: async () => null, setAsideFork() {} },
    listener: {
      permission: async () => undefined,
      title: note("title"),
      contextWindow: note("window"),
      betweenTurns: note("news"),
      agentsSeenAt: () => agents.seenAt,
      quiet: note("quiet"),
    },
    ...options,
  });
  t.after(() => instance.dispose());
  const start = (request = {}) =>
    instance.startTurn({
      piSessionId: "pi-1",
      accountId: ONE,
      cwd: agentDir,
      profile: "strict",
      model: "gemini-4-neon",
      mode: "accept-edits",
      systemPrompt: "Pi's prompt.",
      promptBlocks: [{ type: "text", text: "hello" }],
      ...request,
    });
  const run = async (request) => {
    const turn = await start(request);
    await turn.outcome;
    return instance.status(request?.accountId ?? ONE)[turn.profile].pid;
  };
  return { agy, instance, start, run, accounts, homes, events, agentDir, agents };
}

const tools = (name) => ({ bridgeTools: [{ name, description: name, inputSchema: { type: "object" } }] });

test("a request beside the session runs on the same process, with a prompt of its own, while the session's turn goes on", async (t) => {
  const { agy, instance, start } = pool(t, { scenario: { prompts: [{ ...HOLD, match: "long task" }] } });
  const main = await start({ promptBlocks: [{ type: "text", text: "a long task" }] });
  const summary = await start({ piSessionId: "pi-1#once-1", systemPrompt: "Summarize.", oneOff: true });
  assert.equal((await summary.outcome).status, "ok");
  assert.equal(instance.activeTurn("pi-1"), main);
  assert.equal(agy.processes.length, 1);
  assert.deepEqual(agy.systemPrompts, ["Pi's prompt.", "Summarize."]);
  assert.equal(instance.lastStrictPrompt(ONE).systemPrompt, "Pi's prompt.", "it predicts nothing about the next turn");
  assert.equal(instance.lastStrictPrompt(TWO), undefined, "nor does one account about another");
  await main.cancel();
});

test("after Escape a hung process is replaced before the next prompt, without relying on Pi retries", async (t) => {
  setEnv(t, { PI_ANTIGRAVITY_SESSION_TIMEOUT_MS: "1000" });
  const { start, instance, agy } = pool(t, { scenario: { prompts: [{ hangs: true }] } });
  const first = await start();
  await agy.asked("session/prompt");
  const [{ pid }] = agy.processes;
  await first.cancel();
  assert.equal((await first.outcome).status, "aborted");
  const next = await start({ agySessionId: first.sessionId });
  assert.notEqual(instance.status(ONE).strict.pid, pid);
  assert.equal((await next.outcome).status, "ok");
  await agy.ended(pid);
  assert.equal(agy.requests("session/resume")[0].sessionId, first.sessionId);
  assert.equal(agy.requests("session/prompt").length, 2);
});

test("an unanswered cancel probes a responsive process once and leaves its other turns running", async (t) => {
  const { start, agy } = pool(t, { scenario: { ignoreCancel: true, prompts: [HOLD, HOLD] } });
  const first = await start();
  const other = await start({ piSessionId: "pi-2" });
  await agy.asked("session/prompt", 2);
  const probes = agy.requests("session/list").length;
  await Promise.all([first.cancel(), first.cancel()]);
  const next = await start({ agySessionId: first.sessionId });
  assert.equal((await next.outcome).status, "ok");
  assert.equal(agy.requests("session/list").length, probes + 1);
  assert.equal(agy.processes.length, 1);
  assert.equal(other.settled, false);
});

test("three tool catalogs keep a process of their own; beyond that the one used least recently is stopped", async (t) => {
  const { agy, instance, run } = pool(t);
  const pids = [];
  for (const name of ["one", "two", "three", "one", "four"]) pids.push(await run(tools(name)));
  assert.equal(pids[3], pids[0]);
  assert.equal(new Set(pids).size, 4);
  assert.equal(await run(tools("one")), pids[0], "it was used after the second");
  assert.equal(await run(tools("three")), pids[2]);
  assert.notEqual(await run(tools("two")), pids[1]);
  assert.equal(instance.status(ONE).strict.sessions > 0, true);
  assert.equal(agy.processes.length, 5);
});

test("a process started ahead that the first turn cannot use is stopped once that turn has its own", async (t) => {
  const { agy, instance, run, agentDir } = pool(t);
  await instance.prewarm(ONE, agentDir, { systemPrompt: "Guess.", ...tools("guess") }, false);
  const { pid } = instance.status(ONE).strict;
  assert.notEqual(await run(tools("codemode")), pid);
  await agy.ended(pid);
});

test("a conversation opened ahead for another folder is closed, not used", async (t) => {
  const { agy, instance, start, agentDir } = pool(t);
  await instance.prewarm(ONE, "/", { systemPrompt: "Pi's prompt.", bridgeTools: [] }, true);
  const [{ cwd }] = agy.requests("session/new");
  const turn = await start({ bridgeTools: [] });
  await turn.outcome;
  assert.deepEqual([cwd, agy.requests("session/new")[1].cwd], ["/", agentDir]);
  assert.equal(agy.requests("session/close").length, 1);
  assert.equal(agy.processes.length, 1);
});

test("an account whose home has moved gets new processes, which have the other sign-in", async (t) => {
  const { run, homes, agentDir, agy } = pool(t);
  const before = [await run(), await run({ profile: "orchestration" })];
  assert.deepEqual([await run(), await run({ profile: "orchestration" })], before);
  homes.set(ONE, join(agentDir, "elsewhere"));
  const after = [await run(), await run({ profile: "orchestration" })];
  assert.equal(new Set([...before, ...after]).size, 4);
  await Promise.all(before.map((pid) => agy.ended(pid)));
  assert.equal(agy.processes.at(-1).home, join(agentDir, "elsewhere"));
});

test("after agy has updated itself new turns run the new release, but a process at work on a Swarm keeps its work", async (t) => {
  const { run, start, instance, agy, agents } = pool(t, {
    orchestrationQuietMs: 150,
    scenario: { prompts: [{ ...HOLD, match: "long task" }] },
  });
  const [carrier, swarm] = [await run(), await run({ profile: "orchestration" })];
  agy.install("the next release");
  assert.equal(await run({ profile: "orchestration" }), swarm, "it has reported something a moment ago");
  assert.equal(instance.orchestrationBusy(ONE), true);
  const next = await run();
  assert.notEqual(next, carrier);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(instance.orchestrationBusy(ONE), false);
  agents.seenAt = Number.POSITIVE_INFINITY;
  assert.equal(await run({ profile: "orchestration" }), swarm, "its workers work, however silent the coordinator is");
  agents.seenAt = 0;
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.notEqual(await run({ profile: "orchestration" }), swarm);
  assert.equal(await run(), next);
  const turn = await start({ profile: "orchestration", promptBlocks: [{ type: "text", text: "a long task" }] });
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(instance.orchestrationBusy(ONE), true, "a turn runs, however quiet it is");
  await turn.cancel();
});

test("the end of an account's processes leaves those of the others alone, and a turn on a removed account fails", async (t) => {
  const { run, start, instance, accounts, agy } = pool(t);
  const [first, second] = [await run(), await run({ accountId: TWO })];
  await instance.disposeAccount(TWO);
  await agy.ended(second);
  assert.deepEqual([instance.status(TWO).strict.alive, await run()], [false, first]);
  accounts.ids.pop();
  await assert.rejects(start({ accountId: TWO }), /Antigravity account antigravity-2 is no longer configured/);
  assert.equal(agy.processes.length, 2);
});

for (const [when, end] of [
  ["Pi quits", ({ instance }) => instance.dispose()],
  ["agy crashes", ({ agy }) => process.kill(agy.processes[0].pid, "SIGKILL")],
])
  test(`what agy has started ends with it when ${when}, also what does not listen`, async (t) => {
    const set = pool(t, { scenario: { helper: true } });
    await set.run();
    const [{ pid }] = await set.agy.asked("helper");
    await end(set);
    await until(() => !isRunning(pid), "the end of the helper");
  });

test("a process that is still starting ends with the pool, and nothing starts after that", async (t) => {
  const { start, instance, agy } = pool(t, { scenario: { startDelayMs: 5_000 } });
  const starting = start();
  await agy.asked("spawn");
  await instance.dispose();
  await assert.rejects(starting);
  await agy.ended();
  await assert.rejects(start(), /disposed/);
  assert.equal(agy.processes.length, 1);
});

test("AGY's own profile gets the plan of the account, its limits and its news, and a fork at a message", async (t) => {
  const title = { sessionUpdate: "session_info_update", title: "Fix the login" };
  const { start, instance, events, agentDir, agy } = pool(t, {
    scenario: {
      prompts: [
        {
          updates: [{ sessionUpdate: "usage_update", used: 1, size: 500_000 }, says("on it")],
          after: [title, says("workers are done")],
        },
      ],
    },
  });
  const turn = await start({ profile: "orchestration", promptBlocks: [{ type: "text", text: "/swarm go" }] });
  const { sessionId } = await turn.outcome;
  const heard = (name) => events.filter(([kind]) => kind === name).map(([, detail]) => detail);
  await until(() => heard("news").length, "news between turns");
  assert.deepEqual([heard("window"), heard("title")], [[500_000], ["Fix the login"]]);
  assert.deepEqual(
    heard("news").map(({ delta }) => delta),
    ["workers are done"],
  );
  const { capabilities } = instance.status(ONE).orchestration;
  assert.deepEqual(
    [capabilities.plan, capabilities.serverVersion, capabilities.autoReview],
    ["Example Plan", "1.6.1", true],
  );
  const conversation = { id: sessionId, profile: "orchestration", accountId: ONE };
  assert.match(await instance.forkSession(conversation, agentDir, "step-42"), /fork/);
  assert.deepEqual(agy.requests("session/fork").at(-1)._meta, {
    jetbrains: { air: { fork: { messageId: "step-42" } } },
  });
});

test("toggling always-proceed replaces a busy orchestration process so --dangerously-skip-permissions never leaks", async (t) => {
  const { run, agy } = pool(t, { orchestrationQuietMs: 60_000 });
  const safePid = await run({ profile: "orchestration", mode: "accept-edits" });
  const safeSpawn = agy.processes.find((p) => p.pid === safePid);
  assert.equal(safeSpawn.params.argv.includes("--dangerously-skip-permissions"), false);

  const skipPid = await run({ profile: "orchestration", mode: "always-proceed" });
  assert.notEqual(skipPid, safePid, "switching to always-proceed starts a fresh process even while busy");
  const skipSpawn = agy.processes.find((p) => p.pid === skipPid);
  assert.equal(skipSpawn.params.argv.includes("--dangerously-skip-permissions"), true);
  assert.equal(await run({ profile: "orchestration", mode: "always-proceed" }), skipPid, "same flag reuses process");

  const planPid = await run({ profile: "orchestration", mode: "plan" });
  assert.notEqual(planPid, skipPid, "/plan must never reuse a skip-permissions process");
  const planSpawn = agy.processes.find((p) => p.pid === planPid);
  assert.equal(planSpawn.params.argv.includes("--dangerously-skip-permissions"), false);
});
