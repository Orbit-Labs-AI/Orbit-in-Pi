import assert from "node:assert/strict";
import test from "node:test";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { computeUsageCost } from "../../src/models/pricing.ts";
import { SessionStore } from "../../src/sessions/store.ts";
import { TelemetryReader } from "../../src/telemetry/reader.ts";
import { coveredByBill, reachReported, unbilledTokens, withCacheWrites } from "../../src/turns/billing.ts";
import { UsageLedger } from "../../src/turns/ledger.ts";
import { Reply } from "../../src/turns/reply.ts";
import { RunningTurn } from "../../src/turns/running-turn.ts";
import { TurnSession } from "../../src/turns/session.ts";
import { AgyData, answer, compaction } from "../support/agy-data.mjs";

const step = (input, output, cacheRead = 0, reasoning = 0) => ({
  inputTokens: input,
  outputTokens: output,
  reasoningTokens: reasoning,
  cacheReadTokens: cacheRead,
  cacheWriteTokens: 0,
});
const sums = (input, output, cacheRead = 0) => ({ input, output, reasoning: 0, cacheRead, cacheWrite: 0 });

test("the steps AGY's own count was billed for are recognized in order, whole steps only", () => {
  assert.deepEqual(coveredByBill([step(400, 150, 3000)], sums(400, 150, 3000)), { covered: 1, left: undefined });
  assert.deepEqual(
    coveredByBill([step(100, 10)], sums(300, 30)),
    { covered: 1, left: sums(200, 20) },
    "a step that has not come yet keeps the rest waiting",
  );
  assert.equal(coveredByBill([step(100, 10), step(200, 20), step(5, 1)], sums(300, 30)).covered, 2);
  assert.deepEqual(
    coveredByBill([step(900, 10)], sums(300, 30)),
    { covered: 0, left: undefined },
    "steps that disagree with the bill end it",
  );
  assert.equal(coveredByBill([step(100, 0, 200)], sums(250, 0, 50)).covered, 1, "AGY may count cache reads as input");
});

test("a turn's steps are complete when they reach AGY's count, less what earlier replies were billed", () => {
  const reported = { inputTokens: 1400, outputTokens: 350, thoughtTokens: 180, cachedReadTokens: 8000 };
  const earlier = sums(1000, 200, 5000);
  assert.equal(reachReported([step(400, 150, 3000, 30)], reported, earlier), true);
  assert.equal(reachReported([step(100, 10, 1000)], reported, earlier), false);
});

test("tokens written to the cache are not billed again when an earlier reply had them as input", () => {
  const costOf = (tokens) => computeUsageCost("claude-opus-5-5", tokens);
  const usage = { ...sums(10, 5), totalTokens: 15, cost: costOf(sums(10, 5)) };
  const reported = { inputTokens: 30, outputTokens: 10, cachedWriteTokens: 80 };
  const folded = withCacheWrites(usage, reported, sums(100, 5), costOf);
  assert.deepEqual([folded.input, folded.cacheWrite], [10, 0], "100 + 10 are the 30 uncached and the 80 written");
  const partly = withCacheWrites(usage, reported, sums(70, 5), costOf);
  assert.deepEqual([partly.cacheWrite, partly.totalTokens], [30, 45], "50 of the 80 were counted as input");
  const alone = withCacheWrites(
    { ...usage, input: 2500 },
    { inputTokens: 500, outputTokens: 5, cachedWriteTokens: 2000 },
    sums(0, 0),
    costOf,
  );
  assert.deepEqual([alone.input, alone.cacheWrite], [500, 2000], "a single reply has them moved out of its input");
});

/** The ledger over a conversation in a database of AGY's, with a turn that runs in it. */
function setUp(
  t,
  { waits = { parkedMs: 0, finishedMs: 0 }, store = new SessionStore(`${tempDir(t)}/sessions.json`) } = {},
) {
  const [dirs, readers, reported, asides] = [{}, {}, [], []];
  const dirOf = (account) => (dirs[account] ??= tempDir(t));
  const ledger = new UsageLedger({
    telemetry: { for: (account) => (readers[account] ??= new TelemetryReader(dirOf(account))) },
    catalog: { find: () => undefined },
    usage: {
      outOfTurn: (_id, _conversation, steps) => {
        reported.push(...steps.map(({ stepIdx }) => stepIdx));
        asides.push(...steps);
      },
    },
    waits,
  });
  t.after(() => Object.values(readers).forEach((reader) => reader.dispose()));
  const turnOf = (account) =>
    new RunningTurn({ sessionId: "agy-1", profile: "strict" }, new TurnSession("pi-1", account, store), () => true);
  const turn = turnOf("antigravity-1");
  const stream = { push() {}, end() {} };
  const bill = async (usage, running = turn, signal) => {
    const reply = new Reply(stream, { id: "gemini-4-neon", provider: "antigravity-1", api: "antigravity-acp" });
    await ledger.bill(running, reply, usage, signal);
    return [reply.message.usage.input, reply.message.usage.output, reply.message.usage.cacheRead];
  };
  const write = (...steps) => new AgyData(dirOf("antigravity-1")).write("agy-1", ...steps);
  return { ledger, session: turn.session, turn, turnOf, dirOf, reported, asides, bill, write };
}

const REPORTED = {
  inputTokens: 1400,
  outputTokens: 350,
  totalTokens: 9750,
  cachedReadTokens: 8000,
  thoughtTokens: 180,
};

test("steps that come after AGY's own count was billed are neither billed nor reported again", async (t) => {
  const { ledger, session, reported, bill, write } = setUp(t);
  write(answer({ input: 1000, output: 200, reasoning: 150, cacheRead: 5000 }));
  assert.deepEqual(await bill(), [1000, 200, 5000]);
  assert.deepEqual(await bill(REPORTED), [400, 150, 3000], "what AGY counted beyond the first reply");
  assert.deepEqual(session.binding.fallbackBilled, {
    "agy-1": { input: 400, output: 150, reasoning: 30, cacheRead: 3000, cacheWrite: 0 },
  });
  write(answer({ input: 400, output: 150, reasoning: 30, cacheRead: 3000 }));
  assert.deepEqual(ledger.claim(session, "agy-1"), [], "it was billed already");
  assert.equal(session.binding.fallbackBilled, undefined);
  write(answer({ input: 7, output: 1 }));
  assert.deepEqual(
    ledger.claim(session, "agy-1").map(({ inputTokens }) => inputTokens),
    [7],
    "later work counts once",
  );
  assert.deepEqual(ledger.claim(session, "agy-1"), []);
  assert.deepEqual(reported, []);
});

test("steps that are only a part of AGY's count are billed with the rest of it, and the late ones not again", async (t) => {
  const { ledger, session, bill, write } = setUp(t);
  write(answer({ input: 100, output: 2 }));
  assert.deepEqual(await bill({ inputTokens: 700, outputTokens: 10, totalTokens: 710 }), [700, 10, 0]);
  write(answer({ input: 600, output: 8 }), answer({ input: 5, output: 1 }));
  assert.deepEqual(
    ledger.claim(session, "agy-1").map(({ inputTokens }) => inputTokens),
    [5],
  );
  assert.equal(session.binding.fallbackBilled, undefined);
});

test("the rest of AGY's count is never more than the counts differ by, whatever each takes for cached", () => {
  const count = (inputTokens, cachedReadTokens = 0, cachedWriteTokens = 0) => ({
    inputTokens,
    outputTokens: 10,
    cachedReadTokens,
    cachedWriteTokens,
  });
  const left = (...args) => {
    const { input, cacheRead, cacheWrite } = unbilledTokens(...args);
    return [input, cacheRead, cacheWrite];
  };
  assert.deepEqual(left(count(1000), sums(100, 0, 700)), [200, 0, 0], "AGY's count has cache reads as input");
  assert.deepEqual(left(count(500, 300, 2000), sums(2500, 0)), [0, 300, 0], "the database has cache writes as input");
  assert.deepEqual(left(count(100), sums(300, 20)), [0, 0, 0]);
});

test("two accounts can have a conversation of the same id, as after a copy of a home, and are billed apart", async (t) => {
  const { bill, turnOf, dirOf } = setUp(t);
  const [one, two] = ["antigravity-1", "antigravity-2"];
  new AgyData(dirOf(one)).write("agy-1", answer({ input: 121 }));
  new AgyData(dirOf(two)).write("agy-1", answer({ input: 334 }));
  assert.deepEqual([(await bill(undefined, turnOf(one)))[0], (await bill(undefined, turnOf(two)))[0]], [121, 334]);
});

test("a side question whose steps are not stored is reported with AGY's own count, without the copies it began with", async (t) => {
  const { ledger, asides, write } = setUp(t);
  write(answer({ input: 9000, slug: "gemini-4-hydrogen" }));
  const usage = { inputTokens: 700, outputTokens: 10, totalTokens: 710 };
  await ledger.reportAside("pi-1", { sessionId: "agy-1", usage }, "antigravity-1", 0);
  const [{ stepIdx, inputTokens, outputTokens, modelSlug, cost }] = asides;
  assert.deepEqual(
    [asides.length, stepIdx, inputTokens, outputTokens, modelSlug],
    [1, 1, 700, 10, "gemini-4-hydrogen"],
  );
  assert.ok(cost.total > 0);
});

test("an abort ends the wait for steps, and AGY's count is billed all the same", async (t) => {
  const { bill, turn, write } = setUp(t, { waits: { parkedMs: 60_000, finishedMs: 60_000 } });
  write(answer({ input: 100, output: 2 }));
  const usage = { inputTokens: 700, outputTokens: 10, totalTokens: 710 };
  assert.deepEqual(await bill(usage, turn, AbortSignal.timeout(20)), [700, 10, 0]);
});

test("a bill does not begin anew when another Pi deletes the session's binding meanwhile", async (t) => {
  const store = new SessionStore(`${tempDir(t)}/sessions.json`);
  const { bill, write } = setUp(t, { store });
  write(answer({ input: 1000 }));
  await bill();
  store.delete("pi-1::antigravity-1");
  write(answer({ input: 5 }));
  assert.equal((await bill())[0], 5);
});

test("AGY's own compaction inside a turn is reported beside the reply, not billed to it", async (t) => {
  const { reported, bill, write } = setUp(t);
  write(answer({ input: 100 }), compaction({ input: 9000 }), answer({ input: 20 }));
  assert.equal((await bill())[0], 120);
  assert.deepEqual(reported, [1]);
});

test("the steps a forked conversation begins with are the original's, and are never billed again", async (t) => {
  const { ledger, session, reported, bill, write } = setUp(t);
  session.patch({ strictSessionId: "agy-1", unusedFork: "agy-1" });
  write(answer({ input: 900 }), answer({ input: 800 }));
  ledger.settle(session, "agy-1");
  assert.equal(session.binding.unusedFork, undefined);
  write(answer({ input: 30 }));
  assert.equal((await bill())[0], 30);
  assert.deepEqual(reported, []);
});
