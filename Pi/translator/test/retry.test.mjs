import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULTS, translateOutput, translatePrompt } from "../shared/core.mjs";
import { modelCalls } from "./fixtures/model-calls.mjs";

const answer = (text, extra = {}) => ({ stopReason: "stop", content: [{ type: "text", text }], ...extra });
const textOf = (context) => context.messages[0].content[0].text;
const config = { ...DEFAULTS, cacheEnabled: false, outputEnabled: true };
/** How Pi repeats a request, with its default of three retries, without the waiting. */
const { repeat } = modelCalls({}, { enabled: true }).completion({}, {}, {});
const DIRECTIONS = [
  ["input", translatePrompt, "请检查 `file.ts`。"],
  ["output", translateOutput, "Read `file.ts`."],
];

const without = {
  empty: () => answer(" ", { usage: { output: 2 } }),
  truncated: () => answer("partial", { stopReason: "length", usage: { output: 2 } }),
};
for (const [direction, run, source] of DIRECTIONS)
  for (const [name, reply] of Object.entries(without))
    test(`${direction}: a reply that is ${name} is asked for once more, with the same source, and both count`, async () => {
      for (const recovers of [true, false]) {
        const contexts = [];
        const result = await run(source, {
          config,
          repeat,
          complete: (context) => {
            contexts.push(context);
            return recovers && contexts.length > 1 ? answer(textOf(context), { usage: { output: 3 } }) : reply();
          },
        });
        assert.equal(result.status, recovers ? "translated" : "failed", result.error);
        assert.equal(contexts.length, 2);
        assert.strictEqual(contexts[0], contexts[1]);
        if (recovers) assert.equal(result.usage.output, 5);
        else assert.equal(result.text, undefined);
      }
    });

const failures = {
  "an overload": () => ({ stopReason: "error", errorMessage: "HTTP 503 unavailable", usage: { output: 2 } }),
  "a dropped line": () => {
    throw new Error("read ECONNRESET");
  },
};
for (const [direction, run, source] of DIRECTIONS)
  for (const [name, fail] of Object.entries(failures))
    test(`${direction}: only the host repeats ${name}, as often as it wants`, async () => {
      const ask = async (failing, options) => {
        const contexts = new Set();
        let calls = 0;
        const result = await run(source, {
          config,
          ...options,
          complete: (context) => {
            contexts.add(context);
            return ++calls <= failing ? fail() : answer(textOf(context), { usage: { output: 3 } });
          },
        });
        assert.equal(contexts.size, 1, "the same masked source each time");
        return { calls, ...result };
      };
      const recovered = await ask(3, { repeat });
      assert.deepEqual([recovered.status, recovered.calls], ["translated", 4]);
      assert.equal(recovered.usage.output, name === "an overload" ? 9 : 3);
      const lasting = await ask(9, { repeat });
      assert.deepEqual([lasting.status, lasting.calls, lasting.text], ["failed", 4, undefined]);
      assert.deepEqual((await ask(1, {})).calls, 1, "a host that repeats nothing itself asks once");
    });

for (const [direction, run, source] of DIRECTIONS)
  test(`${direction}: a refusal goes to the other model once, and its answer is final`, async () => {
    for (const second of [{ stopReason: "error", rawStopReason: "refusal" }, answer(" "), undefined]) {
      const asked = [];
      const refuse = (model, reply) => () => {
        asked.push(model);
        return reply;
      };
      const result = await run(source, {
        config,
        repeat,
        complete: refuse("own", { stopReason: "error", rawStopReason: "refusal", errorMessage: "Refused" }),
        ...(second && { fallback: refuse("other", second) }),
      });
      assert.equal(result.status, "failed");
      assert.deepEqual(asked, second ? ["own", "other"] : ["own"]);
    }
  });

test("every attempt has the whole deadline and a signal of its own; a cancellation is never repeated", async () => {
  const signals = [];
  const result = await translatePrompt("请检查", {
    config: { ...config, timeoutMs: 15 },
    repeat,
    complete: (_context, { signal }) => {
      signals.push(signal);
      return signals.length < 3 ? new Promise(() => {}) : answer("Please check.");
    },
  });
  assert.equal(result.status, "translated", result.error);
  assert.deepEqual(
    signals.map(({ aborted }) => aborted),
    [true, true, false],
  );
  for (const reply of [
    () => {
      throw new Error("network connection closed");
    },
    () => ({ stopReason: "error", errorMessage: "HTTP 503" }),
  ]) {
    const controller = new AbortController();
    let calls = 0;
    const cancelled = await translateOutput("Completed answer.", {
      config,
      repeat,
      signal: controller.signal,
      complete: () => {
        calls++;
        controller.abort();
        return reply();
      },
    });
    assert.deepEqual([cancelled.status, calls], ["cancelled", 1]);
  }
});

test("a cancellation ends the wait before the next attempt", async () => {
  const controller = new AbortController();
  const waiting = Promise.withResolvers();
  const patient = modelCalls({}, { enabled: true, baseDelayMs: 60_000 }).completion(
    {},
    {},
    { onRetry: waiting.resolve },
  );
  const pending = translatePrompt("请检查", {
    config,
    signal: controller.signal,
    repeat: patient.repeat,
    complete: () => ({ stopReason: "error", errorMessage: "HTTP 429" }),
  });
  assert.deepEqual(await waiting.promise, { retry: 1, retries: 3, delayMs: 60_000 });
  controller.abort();
  assert.equal((await pending).status, "cancelled");
});

test("faults that asking again can't mend are not repeated", async () => {
  for (const fail of [
    () => {
      throw new Error("No translation model available");
    },
    () => {
      throw new Error("Session changed while translating output");
    },
    () => ({ stopReason: "error", errorMessage: "HTTP 400 invalid request" }),
    () => ({ stopReason: "error", errorMessage: "429 insufficient_quota" }),
    () => answer("", { stopReason: "aborted" }),
    () => answer("Please check.", { stopReason: "toolUse" }),
    () => answer("Lost the literal"),
  ]) {
    let calls = 0;
    const result = await translatePrompt("请检查 `file.ts`", {
      config,
      repeat,
      complete: () => {
        calls++;
        return fail();
      },
    });
    assert.deepEqual([result.status, result.text, calls], ["failed", undefined, 1]);
  }
});

test("a long answer repeats only the part that failed", async () => {
  const calls = new Map();
  const text = Array.from({ length: 6 }, (_, i) => `Paragraph ${i}: ${"Detailed prose. ".repeat(90)}`.trimEnd()).join(
    "\n\n",
  );
  const result = await translateOutput(text, {
    config,
    repeat,
    complete: (context) => {
      const source = textOf(context);
      calls.set(source, (calls.get(source) ?? 0) + 1);
      return source.includes("Paragraph 2:") && calls.get(source) <= 2
        ? { stopReason: "error", errorMessage: "overloaded" }
        : answer(source);
    },
  });
  assert.equal(result.status, "translated", result.error);
  assert.equal(result.text, text);
  assert.deepEqual(
    [...calls.values()].filter((n) => n > 1),
    [3],
  );
});
