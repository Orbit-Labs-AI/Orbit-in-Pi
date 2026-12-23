import assert from "node:assert/strict";
import test from "node:test";
import { ActiveTurn } from "../../src/acp/turn.ts";
import { SilenceWatch } from "../../src/turns/silence.ts";

const BLOCKS = [{ type: "text", text: "go" }];
const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

/** A turn on a connection the test answers for, on a clock it moves. */
function start(t, options = {}) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const [prompts, cancelled] = [[], []];
  const connection = {
    prompt: (_id, blocks) => new Promise((resolve, reject) => void prompts.push({ blocks, resolve, reject })),
    cancel: (id) => void cancelled.push(id),
  };
  const turn = new ActiveTurn(
    "strict",
    {
      id: "turn-1",
      sessionId: "s",
      promptBlocks: BLOCKS,
      timeoutMin: 0,
      inactivityMin: 5,
      steerMode: "concurrent",
      ...options,
    },
    connection,
  );
  const tool = (status, extra = {}) =>
    turn.pushUpdate({ type: "tool_call_update", toolCallId: "t1", status, ...extra });
  const minutes = async (count) => {
    t.mock.timers.tick(count * 60_000);
    await settle();
  };
  return { turn, prompts, cancelled, tool, minutes };
}

test("a turn hands on what AGY does in order, and ends with the answer to its prompt", async (t) => {
  const { turn, prompts } = start(t);
  turn.pushUpdate({ type: "text_delta", delta: "a" });
  turn.pushUpdate({ type: "text_delta", delta: "b" });
  prompts[0].resolve({ stopReason: "end_turn", usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 } });
  assert.deepEqual([(await turn.next()).delta, (await turn.next()).delta, await turn.next()], ["a", "b", null]);
  const { status, usage } = await turn.outcome;
  assert.deepEqual([status, usage.totalTokens], ["ok", 3]);
});

test("what comes after a bounded wait has given up is still delivered", async (t) => {
  const { turn } = start(t);
  const waiting = turn.nextWithin(10);
  t.mock.timers.tick(10);
  assert.equal(await waiting, null);
  turn.pushUpdate({ type: "text_delta", delta: "late" });
  assert.equal((await turn.next()).delta, "late");
});

test("silence ends a turn, but not while a tool of AGY's runs, Pi works, or the user is asked", async (t) => {
  const { turn, cancelled, tool, minutes } = start(t);
  tool("started");
  await minutes(60);
  tool("completed");
  turn.pushBridgeCall({ callId: "c", reject() {} });
  await minutes(60);
  turn.noteUnparked();
  turn.pauseInactivity();
  await minutes(60);
  turn.resumeInactivity();
  await minutes(4);
  turn.pushUpdate({ type: "text_delta", delta: "x" });
  await minutes(4);
  assert.equal(turn.settled, false);
  await minutes(1);
  const { status, stopReason, error } = await turn.outcome;
  assert.deepEqual([status, stopReason], ["error", "inactivity_timeout"]);
  assert.match(error, /5m of inactivity/);
  assert.deepEqual(cancelled, ["s"]);
});

test("news of a call of Pi's tools keeps no turn alive, for the call itself says when it is done", async (t) => {
  const { turn, tool, minutes } = start(t);
  turn.pushUpdate({
    type: "tool_call",
    toolCallId: "t1",
    status: "pending",
    name: "codemode",
    args: {},
    isBridgeCall: true,
  });
  tool("in_progress");
  await minutes(5);
  assert.equal((await turn.outcome).stopReason, "inactivity_timeout");
});

test("the cap of a turn holds whatever it does", async (t) => {
  const { turn, tool, minutes } = start(t, { timeoutMin: 20 });
  tool("in_progress");
  await minutes(20);
  assert.equal((await turn.outcome).stopReason, "timeout");
});

test("a steer takes the answer over: only the end of the last prompt ends the turn, and all of them count", async (t) => {
  const { turn, prompts, cancelled } = start(t);
  const usage = { inputTokens: 1, outputTokens: 1, totalTokens: 2 };
  assert.deepEqual(await turn.steer(BLOCKS), { delivered: true, via: "concurrent-prompt" });
  prompts[0].resolve({ stopReason: "end_turn", usage });
  await settle();
  assert.equal(turn.settled, false);
  prompts[1].resolve({ stopReason: "end_turn", usage });
  assert.equal((await turn.outcome).usage.totalTokens, 4);
  assert.deepEqual(cancelled, []);
  assert.equal((await turn.steer(BLOCKS)).delivered, false, "it has ended");
});

test("steers that interrupt stop the prompt first, one after another", async (t) => {
  const { turn, prompts, cancelled } = start(t, { steerMode: "interrupt" });
  const steers = [turn.steer([{ type: "text", text: "one" }]), turn.steer([{ type: "text", text: "two" }])];
  await settle();
  assert.deepEqual([prompts.length, cancelled.length], [1, 1]);
  prompts[0].resolve({ stopReason: "cancelled" });
  await settle();
  assert.deepEqual([prompts.length, cancelled.length], [2, 2]);
  prompts[1].resolve({ stopReason: "cancelled" });
  assert.deepEqual(
    (await Promise.all(steers)).map(({ via }) => via),
    ["interrupt-prompt", "interrupt-prompt"],
  );
  prompts[2].resolve({ stopReason: "end_turn" });
  assert.equal((await turn.outcome).status, "ok");
  assert.equal((await turn.next()).type, "steer_boundary");
});

test("once a turn is called off a steer is refused, and an AGY that does not answer is not waited for", async (t) => {
  const { turn, prompts, cancelled } = start(t);
  const called = turn.cancel();
  void turn.cancel();
  assert.match((await turn.steer(BLOCKS)).reason, /being cancelled/);
  assert.equal(prompts.length, 1, "no prompt nobody reads");
  t.mock.timers.tick(1_500);
  await called;
  assert.equal((await turn.outcome).status, "aborted");
  assert.deepEqual(cancelled, ["s"], "AGY is told once");
});

test("a turn whose signal has aborted already sends nothing and ends as aborted", async (t) => {
  const { turn, prompts } = start(t, { signal: AbortSignal.abort() });
  assert.equal((await turn.outcome).status, "aborted");
  assert.deepEqual([prompts.length, await turn.next()], [0, null]);
});

test("a call of Pi's tools that comes after the end is refused at once", async (t) => {
  const { turn, prompts } = start(t);
  prompts[0].reject(new Error("Bearer abcdefgh12345678 is over"));
  assert.equal((await turn.outcome).error, "Bearer [REDACTED] is over");
  let refused;
  turn.pushBridgeCall({ callId: "c", reject: (error) => (refused = error) });
  assert.match(refused.message, /already ended/);
});

test("the user hears how long AGY has been silent, from three seconds on, and no more once it speaks or asks", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  const told = [];
  let isPaused = false;
  const watch = new SilenceWatch({
    modelId: "gemini-4-neon",
    isPaused: () => isPaused,
    tell: (silence) => told.push(silence && `${silence.phase} ${silence.elapsedMs / 1000}`),
  });
  const pass = (ms) => {
    for (let at = 0; at < ms; at += 100) t.mock.timers.tick(100);
    return told.splice(0);
  };
  watch.heard();
  assert.deepEqual(pass(2_900), [], "a quick answer shows nothing");
  assert.deepEqual(pass(100), ["thinking 3"]);
  assert.deepEqual(pass(2_000), ["thinking 4", "thinking 5"]);
  watch.heard("generating");
  assert.deepEqual(pass(3_000), [undefined, "generating 3"]);
  watch.tool("t1", "in_progress");
  assert.deepEqual(pass(9_000), [undefined], "a tool that runs is no silence");
  watch.tool("t1", "completed");
  isPaused = true;
  assert.deepEqual(pass(9_000), []);
  isPaused = false;
  assert.deepEqual(pass(3_000), ["thinking 3"]);
  watch.stop();
  assert.deepEqual(pass(60_000), [undefined]);
});
