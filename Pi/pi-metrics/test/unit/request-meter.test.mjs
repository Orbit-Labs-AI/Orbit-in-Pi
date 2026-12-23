import assert from "node:assert/strict";
import test from "node:test";
import { effectiveRate } from "../../src/requests/throughput.ts";
import { tokens } from "../support/pricing.mjs";
import { recordOf, REPLY, streamed } from "../support/requests.mjs";

const rate = (events, options) => recordOf(events, options).outputTps;

test("the first token is the first output of any kind, and the tools that follow a reply change none of its times", () => {
  const { meter, clock } = streamed([
    [600, "text_start", "ignored"],
    [700, "text_delta", ""],
    [800, "thinking_delta", "abcd"],
    [1000, "toolcall_delta", '{"x":1}'],
    [1200, "text_delta", "done"],
    [1800],
  ]);
  clock.time = 180_000;
  meter.observe("text_delta", "late");
  const { ttftMs, firstThinkingMs, firstToolCallMs, firstTextMs, firstDeltaKind, responseMs, streamMs, ...rest } =
    meter.view();
  assert.deepEqual(
    { ttftMs, firstThinkingMs, firstToolCallMs, firstTextMs, firstDeltaKind, responseMs, streamMs },
    {
      ttftMs: 800,
      firstThinkingMs: 800,
      firstToolCallMs: 1000,
      firstTextMs: 1200,
      firstDeltaKind: "thinking_delta",
      responseMs: 1800,
      streamMs: 1000,
    },
  );
  assert.deepEqual(rest.charactersByKind, { thinking: 4, text: 4, toolArguments: 7 });
  assert.equal(rest.deltaCount, 3);
  const first = meter.view(true);
  meter.finish();
  assert.deepEqual(meter.view(true), first, "a request ends once");
});

test("a reply whose request nobody saw has no times, only counts", () => {
  const { meter } = streamed(REPLY, { started: false });
  const { startedAt, ttftMs, responseMs, timingBasis, observedCharacters } = meter.view();
  assert.deepEqual(
    [startedAt, ttftMs, responseMs, timingBasis, observedCharacters],
    [null, null, null, "unavailable", 12],
  );
});

test("the live rate counts what was seen in the last two seconds, a character of two code units once", () => {
  const { meter, clock } = streamed([[500, "text_delta", "😀😀😀😀"]]);
  assert.equal(meter.view().liveTps, null, "one piece tells no rate");
  clock.time = 1000;
  meter.observe("thinking_delta", "你好ab");
  assert.equal(meter.view().observedCharacters, 8);
  assert.equal(meter.view().liveTps, 2, "8 characters are 2 tokens, in the second since the request began");
  clock.time = 25_000;
  assert.equal(meter.view().liveTps, 0);
  meter.observe("text_delta", "12345678");
  clock.time = 25_500;
  assert.equal(meter.view().liveTps, 1);
});

test("the wait for the first token is no part of the rate", () => {
  const rates = [0, 20_000, 300_000].map((wait) =>
    rate([[wait, "text_delta", "first"], [wait + 5000, "text_delta", "last"], [wait + 5000]]),
  );
  assert.deepEqual(rates, [12, 12, 12], "60 tokens in 5 s: the other 40 were reasoning nobody saw");
});

test("reasoning decoded before the first token leaves the rate, by the time its thinking blocks took", () => {
  const cases = {
    // Claude Opus 5.6 sends empty pieces while it thinks, and a summary once a block is done.
    "a summary after the reasoning": {
      events: [
        [500, "thinking_start"],
        [1500, "thinking_delta"],
        [10_400, "thinking_delta", "summary"],
        [10_500, "thinking_end"],
        [10_600, "text_delta", "answer"],
        [12_400],
      ],
      reasoning: 1000,
      hidden: 990,
      tps: 105,
    },
    "a summary that streams": {
      events: [
        [1000, "thinking_start"],
        [2000, "thinking_delta", "first"],
        [11_000, "thinking_end"],
        [11_100, "text_delta", "answer"],
        [13_000],
      ],
      reasoning: 1000,
      hidden: 100,
      tps: 100,
    },
    "reasoning as it is": {
      events: [[1000, "thinking_start"], [1000, "thinking_delta", "first"], [11_000, "thinking_end"], [13_000]],
      reasoning: 1000,
      hidden: 0,
      tps: 100,
    },
    "a second block after the first word": {
      events: [
        [1000, "thinking_start"],
        [5000, "thinking_end"],
        [5000, "text_delta", "plan"],
        [6000, "thinking_start"],
        [10_000, "thinking_end"],
        [10_000, "text_delta", "answer"],
        [13_000],
      ],
      reasoning: 800,
      hidden: 400,
      tps: 100,
    },
    "a block that ends only with the reply": {
      events: [
        [1000, "thinking_start"],
        [9000, "thinking_delta", "summary"],
        [11_000, "text_delta", "answer"],
        [13_000, "thinking_end"],
        [13_000],
      ],
      reasoning: 1000,
      hidden: 800,
      tps: 100,
    },
    "reasoning nobody saw": { events: [[20_000, "text_delta", "x"], [25_000]], reasoning: 1000, hidden: 1000, tps: 40 },
  };
  for (const [name, { events, reasoning, hidden, tps }] of Object.entries(cases)) {
    const record = recordOf(events, { output: 1200, reasoning });
    assert.deepEqual([record.hiddenReasoningTokens, record.outputTps], [hidden, tps], name);
    assert.equal(effectiveRate(JSON.parse(JSON.stringify(record))), tps, `${name}: read back`);
  }
});

test("a reply that came in one piece from a buffer has a rate only when its provider knows how long it took", () => {
  const burst = [[6000, "text_delta", "blue"], [6010]];
  const timed = (providerTiming, events = burst) =>
    recordOf(events, { output: 20, reasoning: 18, durationMs: 6010, providerTiming });
  for (const timing of [undefined, null, [], { ttftMs: 4000, streamMs: 5 }, { ttftMs: 5000, streamMs: 0 }])
    assert.deepEqual([timed(timing).outputTps, timed(timing).rateUnavailable], [null, "unknown-stream-duration"]);
  const known = timed({ ttftMs: 4000, streamMs: 500 });
  assert.deepEqual([known.ttftMs, known.streamMs, known.outputTps], [4000, 500, 4]);
  const tooLate = timed({ ttftMs: 9999, streamMs: 1500 });
  assert.deepEqual([tooLate.ttftMs, tooLate.streamMs], [6000, 1500], "a first token after the end is no first token");
  for (const events of [
    [[5000, "text_delta", "a"], [5010, "text_delta", "b"], [5015]],
    [[5000, "text_delta", "one piece, but it took its time"], [5030]],
  ])
    assert.equal(timed({ ttftMs: 1000, streamMs: 4000 }, events).ttftMs, 5000, "what was seen counts");
});

test("a rate needs a complete reply with sound numbers", () => {
  for (const stopReason of ["error", "aborted", "deferred"])
    assert.equal(recordOf(REPLY, { stopReason }).rateUnavailable, "incomplete-response");
  assert.equal(recordOf(REPLY, { output: 0, reasoning: 0 }).rateUnavailable, "missing-output-usage");
  assert.equal(recordOf([[1000, "text_delta", "x"], [3000]], { output: 40 }).rateUnavailable, "hidden-output-only");
  assert.equal(recordOf([[1000]]).rateUnavailable, "unknown-stream-duration", "nothing was seen of it");
  for (const wrong of [{ output: -1 }, { output: Infinity }, { output: NaN }, { reasoning: -1 }, { output: 10 }]) {
    const record = recordOf(REPLY, wrong);
    assert.equal(record.rateUnavailable, "invalid-output-usage");
    assert.equal(effectiveRate(record), null, "also once its stored usage was cleaned");
  }
});

test("a record says what is known of the reasoning, and holds nothing of what was said", () => {
  const record = recordOf();
  assert.deepEqual(
    [record.reasoningTokens, record.reasoningBreakdown, record.hiddenReasoningTokens],
    [40, "positive", 0],
  );
  assert.equal(record.providerDurationMs, 1500);
  for (const reasoning of [null, 0]) {
    const unknown = recordOf(REPLY, { reasoning });
    assert.deepEqual([unknown.reasoningTokens, unknown.reasoningBreakdown], [reasoning, "zero-or-unreported"]);
    assert.equal(unknown.hiddenReasoningTokens, null);
  }
  assert.ok(!JSON.stringify(record).includes("private"));
});

test("a reply several models made is recorded at the price of its parts", () => {
  const part = {
    provider: "google",
    model: "flash",
    input: 1e6,
    output: 1e5,
    cacheRead: 0,
    cacheWrite: 0,
    costUsd: 0.8,
  };
  const record = recordOf(REPLY, {
    provider: "antigravity",
    usage: tokens({ input: 1e6, output: 1e5 }),
    orbitUsage: { contract: "orbit.pi-metrics.usage.v1", kind: "exact", parts: [part] },
  });
  assert.equal(record.usage.cost.total, 0.8);
});

test("every sample of a long reply is handed out once, the silent ones too", () => {
  const { meter, clock } = streamed([]);
  const saved = [];
  meter.sample(true);
  for (let step = 1; step <= 1000; step++) {
    clock.time = step * 250;
    if (step > 10) meter.observe("thinking_delta", "abcd");
    meter.sample();
    meter.sample();
    if (step % 100) continue;
    saved.push(...meter.pendingSamples);
    meter.acknowledgeSamples();
  }
  clock.time += 100;
  meter.finish();
  saved.push(...meter.pendingSamples);
  assert.equal(saved.length, 1002);
  assert.equal(meter.view().sampleCount, 1002);
  assert.ok(saved.slice(0, -1).every(({ elapsedMs }, index) => elapsedMs === index * 250));
  assert.ok(saved.slice(0, 11).every(({ tps, observedCharacters }) => tps === null && !observedCharacters.thinking));
  assert.equal(saved.at(-1).observedCharacters.thinking, 990 * 4);
  assert.deepEqual(meter.view().samples, [], "drawing copies none of them");
});
