import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { recordingContext } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { readJson, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { DONE, PROGRAM, session } from "../support/notify.mjs";

const failing = (result) => async () => ({ ...DONE, code: 1, ...result });

test("when a run is over, one banner names the folder that waits, and Pi does not wait for macOS", async (t) => {
  const never = new Promise(() => undefined);
  const { calls, settle, record } = await session(t, { answer: () => never });
  assert.deepEqual(calls, [], "loading and starting tell nobody");
  await settle();
  const [{ command, args, options }] = calls;
  assert.equal(command, "python3");
  const words = ["--mode", "banner", "--sound", "Glass", "--title=Pi · project", "--", "Ready for input"];
  assert.deepEqual([calls.length, args], [1, [PROGRAM, ...words]]);
  assert.ok(options.timeout >= 30_000, "longer than the program needs to give up by itself");
  assert.deepEqual(record.notices, []);
});

for (const [who, options, aborted] of [
  ["a run the user stopped", {}, true],
  ["a run whose signal is aborted", { context: { signal: AbortSignal.abort() } }],
  ["a subagent in a process of its own", { child: "1" }],
  ["a child with a true flag", { child: "true" }],
  ["a nested Rex agent", { env: { REX_AGENT_DEPTH: "2" } }],
  ["a child with a named agent", { env: { PI_SUBAGENT_CHILD_AGENT: "review" } }],
  ["a child with a parent process", { env: { PI_SUBAGENT_PARENT_PID: "42" } }],
  ["a child with a run ID", { env: { PI_SUBAGENT_RUN_ID: "run" } }],
  ["a print run", { context: { mode: "print", hasUI: false } }],
  ["a JSON run that claims to have an interface", { context: { mode: "json" } }],
  ["a session without an interface", { context: { hasUI: false } }],
  ["alerts that are off", { config: { schema: 1, alert: { enabled: false } } }],
]) {
  test(`${who} tells nobody`, async (t) => {
    const { calls, settle } = await session(t, options);
    await settle(aborted);
    assert.deepEqual(calls, []);
  });
}

for (const [who, options] of [
  ["a top-level Rex session", { env: { REX_AGENT_DEPTH: "0" } }],
  ["an RPC session", { context: { mode: "rpc" } }],
  ["a session whose child marker is off", { child: "0" }],
]) {
  test(`${who} is told`, async (t) => {
    const { calls, settle } = await session(t, options);
    await settle();
    assert.equal(calls.length, 1);
  });
}

test("what went wrong is said in Pi, once, in plain and short words", async (t) => {
  const long = `\u001b[31mpi-notify: error: banner exited with status 1: \u0007denied ${"x".repeat(2_000)}\n`;
  for (const [result, words] of [
    [{ stderr: "spawn python3 ENOENT" }, /^Pi Notify: python3 was not found on PATH\.$/],
    [
      { stderr: "python3: can't open file '/gone/pi_notify.py': [Errno 2] No such file or directory", code: 2 },
      /^Pi Notify: python3: can't open file '\/gone\/pi_notify\.py'/,
    ],
    [{ stderr: "", killed: true, code: 143 }, /^Pi Notify: macOS did not answer in time\.$/],
    [{ stderr: long }, /^Pi Notify: banner exited with status 1: +denied x+$/],
    [{ stderr: "", code: 9 }, /^Pi Notify: pi_notify\.py ended with code 9\.$/],
  ]) {
    const { calls, settle, record } = await session(t, { answer: failing(result) });
    await settle();
    await nextTurn();
    assert.equal(record.notices.length, 1);
    assert.equal(record.notices[0].level, "warning");
    assert.match(record.notices[0].message, words);
    assert.ok(record.notices[0].message.length < 520);
    assert.equal(calls.length, 1, "no second try and no dialog instead");
  }
});

test("a failure after the session ended, or after the user stopped it, is no news", async (t) => {
  const late = Promise.withResolvers();
  const ended = await session(t, { answer: () => late.promise });
  await ended.settle();
  await ended.end();
  ended.expire();
  late.resolve({ ...DONE, code: 1, stderr: "late" });
  await nextTurn();
  assert.deepEqual(ended.record.notices, []);
  const stop = new AbortController();
  const stopped = await session(t, {
    context: { signal: stop.signal },
    answer: async () => (stop.abort(), { ...DONE, code: 143, killed: true }),
  });
  await stopped.settle();
  await nextTurn();
  assert.deepEqual(stopped.record.notices, []);
});

test("/notify off and on are the setting, and a test tells what to check when nothing appears", async (t) => {
  const { run, settle, calls, agentDir, record } = await session(t);
  await run("off");
  await settle();
  assert.deepEqual(calls, []);
  assert.deepEqual(readJson(join(agentDir, "pi-notify", "config.json")), { schema: 1, alert: { enabled: false } });
  await run("test");
  assert.equal(calls.length, 1, "a test works while alerts are off");
  assert.match(record.notices.at(-1).message, /Script Editor in System Settings > Notifications, and check Focus/);
  await run("on");
  await settle();
  assert.equal(calls.length, 2);
});

test("two Pi sessions see each other's alert choices on settlement, not a timer", async (t) => {
  const first = await session(t);
  const other = await session(t, { agentDir: first.agentDir, answer: () => new Promise(() => undefined) });
  await first.run("off");
  await other.settle();
  assert.deepEqual(other.calls, []);
  await first.run("set alert.mode dialog");
  await first.run("on");
  await other.settle();
  assert.deepEqual(other.calls[0].args.slice(1, 3), ["--mode", "dialog"]);
  await first.run("off");
  await other.settle();
  assert.equal(other.calls.length, 1);
  assert.equal(other.calls[0].options.signal.aborted, true);
  writeFiles(first.agentDir, { "pi-notify/config.json": "{" });
  await other.settle();
  assert.equal(other.calls.length, 1, "an unreadable file does not silently re-enable alerts");
});

for (const [reason, stop] of [
  ["the next run starts", (app) => app.start()],
  ["alerts are switched off", (app) => app.run("off")],
  ["the setting is disabled", (app) => app.run("set alert.enabled off")],
]) {
  test(`when ${reason}, Pi cancels its pending automatic alert without a late warning`, async (t) => {
    const pending = Promise.withResolvers();
    const app = await session(t, { answer: () => pending.promise });
    await app.settle();
    await stop(app);
    assert.equal(app.calls[0].options.signal.aborted, true);
    pending.resolve({ ...DONE, code: 1, stderr: "late" });
    await nextTurn();
    assert.equal(
      app.record.notices.some(({ message }) => message.includes("late")),
      false,
    );
  });
}

test(
  "Pi takes messages while a /notify test is open, which a run leaves alone, and hears how it went",
  { timeout: 5_000 },
  async (t) => {
    const pending = Promise.withResolvers();
    const app = await session(t, { answer: () => pending.promise });
    await app.run("test");
    await app.start();
    assert.equal(app.calls[0].options.signal.aborted, false);
    assert.deepEqual(app.record.notices, []);
    pending.resolve(DONE);
    await nextTurn();
    assert.match(app.last.message, /macOS was asked/);
  },
);

test("outside macOS a run that ends starts no program and brings no warning; the bell rings, and a test says so", async (t) => {
  const config = { schema: 1, alert: { bell: true } };
  const app = await session(t, { system: "linux", config, context: { mode: "rpc" } });
  await app.settle();
  await app.run("test");
  assert.deepEqual(app.calls, []);
  assert.deepEqual(app.record.notices, [
    {
      message: "Banners, dialogs and sounds need macOS. The terminal bell works here: /notify set alert.bell on",
      level: "info",
    },
  ]);
});

test("a test that fails says why", async (t) => {
  const app = await session(t, { answer: failing({ stderr: "spawn python3 ENOENT" }) });
  await app.run("test");
  assert.deepEqual(app.last, { message: "python3 was not found on PATH.", level: "error" });
});

test("the next session receives neither a stale warning nor an old alert process", async (t) => {
  const pending = Promise.withResolvers();
  const app = await session(t, { answer: () => pending.promise });
  await app.settle();
  await app.end();
  const replacement = recordingContext("/next");
  await app.api.emit("session_start", { reason: "new" }, replacement.ctx);
  pending.resolve({ ...DONE, code: 1, stderr: "previous folder" });
  await nextTurn();
  assert.deepEqual(replacement.record.notices, []);
  assert.equal(app.calls[0].options.signal?.aborted, true);
  await app.api.emit("agent_settled", { aborted: false }, replacement.ctx);
  assert.equal(app.calls[1].options.signal.aborted, false);
});

test("an abort that rejects the launcher must not turn into a warning", async (t) => {
  const stop = new AbortController();
  const app = await session(t, {
    context: { signal: stop.signal },
    answer: async () => {
      stop.abort();
      throw Error("aborted");
    },
  });
  await app.settle();
  await nextTurn();
  assert.deepEqual(app.record.notices, []);
});

test("a killed child cannot report successful delivery even if it exited zero", async (t) => {
  const app = await session(t, { answer: async () => ({ ...DONE, killed: true }) });
  await app.run("test");
  assert.equal(app.last.level, "error");
});

test("testing a silent setup explains when nothing was requested, including RPC with only the bell", async (t) => {
  for (const [mode, bell] of [
    ["tui", false],
    ["rpc", true],
  ]) {
    const app = await session(t, { context: { mode }, config: { alert: { mode: "silent", sound: "none", bell } } });
    await app.run("test");
    assert.equal(app.calls.length, 0);
    assert.doesNotMatch(app.last.message, /macOS was asked/);
    assert.match(app.last.message, /nothing|no alert/i);
  }
});

test("extra words cannot disable automatic alerts or send an unintended test", async (t) => {
  const app = await session(t);
  await app.run("off typo");
  assert.equal(app.last.level, "warning");
  await app.run("test unexpected");
  assert.equal(app.calls.length, 0);
  await app.settle();
  assert.equal(app.calls.length, 1);
});
