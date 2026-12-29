import assert from "node:assert/strict";
import test from "node:test";
import { effectiveRate } from "../../src/requests/throughput.ts";
import { recordOf, REPLY, streamed } from "../support/requests.mjs";

const rate = (events, options) => effectiveRate(recordOf(events, options));

test("a burst of many pieces tells neither a live rate nor a decode rate", () => {
  const burst = Array.from({ length: 110 }, (_, n) => [6600 + n * 0.11, "toolcall_delta", "x".repeat(20)]);
  assert.equal(rate([...burst, [6613]], { output: 829, reasoning: 0 }), null);
  const { meter, clock } = streamed(burst);
  clock.time = 7500;
  assert.equal(meter.view().liveTps, null);
  assert.equal(rate([...burst, [7500]], { output: 829, reasoning: 0 }), null);
});

test("only the output after the first burst measures speed, including a tool call delivered at the end", () => {
  const held = Array.from({ length: 24 }, (_, n) => [5000 + n, "text_delta", "x".repeat(20)]);
  const rest = Array.from({ length: 24 }, (_, n) => [5100 + (n + 1) * (2000 / 24), "text_delta", "x".repeat(20)]);
  const usage = { output: 240, reasoning: 0 };
  assert.equal(rate([...held, ...rest, [7100]], usage), 60);
  assert.equal(rate([...held, [7100, "toolcall_delta", "x".repeat(480)], [7100]], usage), 60);
  assert.equal(rate([...held, [5599, "text_delta", "a"], [5599]], usage), null);
});

test("when delivery closes the gap between chunks, the wait is still known but the rate can be lost", () => {
  const received = (first) =>
    recordOf([[first, "text_delta", "All "], [950, "text_delta", "done."], [955]], { output: 24, reasoning: 4 });
  const early = received(250);
  assert.deepEqual(early.decoded, [(24 - 4) * (5 / 9), 605]);
  const late = received(450);
  assert.deepEqual([late.ttftMs, late.streamMs, late.decoded], [450, 505, null]);
});

test("a delayed block of reasoning can take longer than the initial burst to arrive", () => {
  const events = [
    [50_000, "thinking_delta", "a".repeat(2000)],
    [50_800, "thinking_delta", "b".repeat(9000)],
    [51_000, "text_delta", "x".repeat(500)],
    [53_000],
  ];
  const { meter } = streamed(events);
  assert.equal(meter.view().liveTps, null);
  assert.equal(rate(events, { output: 10_200, reasoning: 10_000 }), null);
  assert.equal(
    rate(events, { output: 10_200, reasoning: 10_000, providerTiming: { ttftMs: 2000, streamMs: 51_000 } }),
    200,
    "actual server timing still counts",
  );
});

test("a synthetic estimate cannot contribute to a rate", () => {
  assert.equal(rate(REPLY, { orbitUsage: { contract: "orbit.pi-metrics.usage.v1", kind: "synthetic" } }), null);
});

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
  const { ttftMs, responseMs, streamMs, observedTokens, heldTokens } = meter.view();
  assert.deepEqual([ttftMs, responseMs, streamMs, observedTokens, heldTokens], [800, 1800, 1000, 15 / 4, 1]);
  const first = meter.view();
  meter.finish();
  assert.deepEqual(meter.view(), first, "a request ends once");
});

test("a reply whose request nobody saw has no wait time", () => {
  const { meter } = streamed(REPLY, { started: false });
  const { ttftMs, responseMs, observedTokens } = meter.view();
  assert.deepEqual([ttftMs, responseMs, observedTokens], [null, null, 10 / 4]);
});

test("the live rate counts what was seen in the last two seconds, a character of two code units once", () => {
  const { meter, clock } = streamed([[500, "text_delta", "😀😀😀😀"]]);
  assert.equal(meter.view().liveTps, null, "one piece tells no rate");
  clock.time = 1000;
  meter.observe("thinking_delta", "😀abcd");
  assert.equal(meter.view().observedTokens, 6);
  assert.equal(meter.view().liveTps, null, "less than half a second after the burst");
  clock.time = 1100;
  assert.equal(meter.view().liveTps, 4, "two new tokens in half a second");
  clock.time = 25_000;
  assert.equal(meter.view().liveTps, 0);
  meter.observe("text_delta", "12345678");
  clock.time = 25_500;
  assert.equal(meter.view().liveTps, 1);
});

test("Chinese text has the speed of its tokens, live and behind the opening burst", () => {
  // A hundred tokens a second, as a hundred characters of Chinese or as four hundred of English.
  for (const piece of ["中文测速按词元估算", "x".repeat(36)]) {
    const pieces = Array.from({ length: 20 }, (_, n) => [1200 + n * 90, "text_delta", piece]);
    const { meter, clock } = streamed([[1000, "text_delta", "a"], ...pieces]);
    clock.time = 2900;
    assert.equal(meter.view().liveTps, 100, piece);
  }
  const burst = [0, "text_delta", "x".repeat(400)];
  const events = [burst, [1000, "text_delta", "字".repeat(900)], [2100]];
  assert.equal(rate(events, { output: 1000, reasoning: 0 }), 450, "the burst was a tenth of the tokens, not a third");
});

test("the wait for the first token is no part of the rate", () => {
  const rates = [0, 20_000, 300_000].map((wait) =>
    rate([[wait, "text_delta", "a"], [wait + 5000, "text_delta", "x".repeat(49)], [wait + 5000]]),
  );
  assert.ok(
    rates.every((n) => Math.abs(n - 12) < 1e-9),
    "60 tokens in 5 s: the other 40 were reasoning nobody saw",
  );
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
    },
    "reasoning as it is": {
      events: [[1000, "thinking_start"], [1000, "thinking_delta", "first"], [11_000, "thinking_end"], [13_000]],
      reasoning: 1000,
      hidden: 0,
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
    },
    "reasoning nobody saw": { events: [[20_000, "text_delta", "x"], [25_000]], reasoning: 1000, hidden: 1000 },
  };
  for (const [name, { events, reasoning, hidden }] of Object.entries(cases)) {
    const measured = streamed(events).meter.view();
    assert.equal(Math.round(measured.reasoningLeadShare * reasoning), hidden, name);
    const record = recordOf(events, { output: 1200, reasoning });
    const { observedTokens, heldTokens, streamMs } = measured;
    const expected =
      heldTokens === observedTokens
        ? null
        : [(1200 - hidden) * ((observedTokens - heldTokens) / observedTokens), streamMs - 100];
    assert.deepEqual(record.decoded, expected, name);
  }
});

test("a reply that came in one piece from a buffer has a rate only when its provider knows how long it took", () => {
  const burst = [[6000, "text_delta", "blue"], [6010]];
  const timed = (providerTiming, events = burst) =>
    recordOf(events, { output: 20, reasoning: 18, durationMs: 6010, providerTiming });
  for (const timing of [undefined, null, [], { ttftMs: 4000, streamMs: 5 }, { ttftMs: 5000, streamMs: 0 }])
    assert.equal(effectiveRate(timed(timing)), null);
  const known = timed({ ttftMs: 4000, streamMs: 500 });
  assert.deepEqual([known.ttftMs, known.streamMs, effectiveRate(known)], [4000, 500, 4]);
  const tooLate = timed({ ttftMs: 9999, streamMs: 1500 });
  assert.deepEqual([tooLate.ttftMs, tooLate.streamMs], [6000, 1500], "a first token after the end is no first token");
  for (const events of [
    [[5000, "text_delta", "a"], [5010, "text_delta", "b"], [5015]],
    [[5000, "text_delta", "one piece, but it took its time"], [5030]],
  ])
    assert.equal(
      timed({ ttftMs: 1000, streamMs: 4000 }, events).ttftMs,
      1000,
      "the server clock has no delivery burst",
    );
});

test("a rate needs a complete reply with sound numbers", () => {
  for (const stopReason of ["error", "aborted", "deferred"]) assert.equal(rate(REPLY, { stopReason }), null);
  assert.equal(rate(REPLY, { output: 0, reasoning: 0 }), null);
  assert.equal(
    rate([[1000, "text_delta", "x"], [2000, "text_delta", "y"], [3000]], { output: 40 }),
    null,
    "all reasoning",
  );
  assert.equal(rate([[1000]]), null, "nothing was seen of it");
  for (const wrong of [{ output: -1 }, { output: Infinity }, { output: NaN }, { reasoning: -1 }, { output: 10 }])
    assert.equal(rate(REPLY, wrong), null);
  for (const reasoning of [null, 0]) assert.equal(rate(REPLY, { reasoning }), 100);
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
  meter.sample(true);
  saved.push(...meter.pendingSamples);
  assert.equal(saved.length, 1002);
  assert.ok(saved.slice(0, -1).every(({ elapsedMs }, index) => elapsedMs === index * 250));
  assert.ok(saved.slice(0, 11).every(({ tps, observedCharacters }) => tps === null && !observedCharacters.thinking));
  assert.equal(saved.at(-1).observedCharacters.thinking, 990 * 4);
  assert.equal("samples" in meter.view(), false, "drawing copies none of them");
});
