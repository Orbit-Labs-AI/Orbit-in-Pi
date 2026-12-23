import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULTS, translateOutput, translatePrompt } from "../shared/core.mjs";

const answer = (text, extra = {}) => ({ stopReason: "stop", content: [{ type: "text", text }], ...extra });
const config = { ...DEFAULTS, cacheEnabled: false, outputEnabled: true };
const failures = {
  missing: () => undefined,
  empty: () => answer(" "),
  truncated: () => answer("partial", { stopReason: "length", usage: { output: 2 } }),
  api: () => ({ stopReason: "error", errorMessage: "HTTP 503 unavailable", usage: { output: 2 } }),
  transport: () => {
    throw Object.assign(new Error("socket reset"), { code: "ECONNRESET" });
  },
  rejected: () => {
    throw Object.assign(new Error("Bad upstream reply"), { status: 400 });
  },
};
for (const output of [false, true])
  for (const [name, fail] of Object.entries(failures)) {
    test(`${output ? "output" : "input"} retries ${name} once with the exact masked source and counts both responses`, async () => {
      const run = output ? translateOutput : translatePrompt,
        contexts = [];
      const result = await run(output ? "Read `file.ts`." : "请检查 `file.ts`。", {
        config,
        complete: (context) => {
          contexts.push(context);
          return contexts.length === 1 ? fail() : answer(context.messages[0].content[0].text, { usage: { output: 3 } });
        },
      });
      assert.equal(result.status, "translated", result.error);
      assert.equal(contexts.length, 2);
      assert.strictEqual(contexts[0], contexts[1]);
      assert.equal(result.usage.output, ["api", "truncated"].includes(name) ? 5 : 3);
    });
  }

for (const output of [false, true])
  test(`${output ? "output" : "input"} has one retry budget, shared with refusal fallback`, async () => {
    const run = output ? translateOutput : translatePrompt;
    for (const refusalFirst of [false, true]) {
      let calls = 0,
        fallbacks = 0;
      const result = await run(output ? "Read the report." : "请检查报告。", {
        config,
        complete: () => {
          calls++;
          return { stopReason: "error", ...(refusalFirst || calls > 1 ? { rawStopReason: "refusal" } : {}) };
        },
        fallback: () => {
          fallbacks++;
          return { stopReason: "error", rawStopReason: "refusal" };
        },
      });
      assert.equal(result.status, "failed");
      assert.equal(result.text, undefined);
      assert.equal(calls + fallbacks, 2);
      assert.equal(fallbacks, refusalFirst ? 1 : 0);
    }
  });

test("deadlines retry with a fresh signal; explicit cancellation never retries", async () => {
  const signals = [];
  const result = await translatePrompt("请检查", {
    config: { ...config, timeoutMs: 15 },
    complete: (_context, { signal }) => {
      signals.push(signal);
      return signals.length === 1 ? new Promise(() => {}) : answer("Please check.");
    },
  });
  assert.equal(result.status, "translated", result.error);
  assert.equal(signals.length, 2);
  assert.equal(signals[0].aborted, true);
  assert.equal(signals[1].aborted, false);
  const controller = new AbortController();
  let calls = 0;
  const cancelled = await translateOutput("Completed answer.", {
    config,
    signal: controller.signal,
    complete: () => {
      calls++;
      controller.abort();
      throw new Error("network connection closed");
    },
  });
  assert.equal(cancelled.status, "cancelled");
  assert.equal(calls, 1);
});

test("local faults, cancellation responses and corrupt literal markers never retry", async () => {
  for (const fail of [
    () => {
      throw new Error("No translation model available");
    },
    () => {
      throw new Error("Session changed while translating output");
    },
    () => {
      throw Object.assign(new Error("Aborted"), { name: "AbortError" });
    },
    () => answer("", { stopReason: "aborted" }),
    () => answer("Lost the literal"),
  ]) {
    let calls = 0;
    const result = await translatePrompt("请检查 `file.ts`", {
      config,
      complete: () => {
        calls++;
        return fail();
      },
    });
    assert.equal(result.status, "failed");
    assert.equal(result.text, undefined);
    assert.equal(calls, 1);
  }
});

test("long output retries only the failed part, never successful siblings or joined text", async () => {
  const calls = new Map();
  const text = Array.from({ length: 6 }, (_, i) => `Paragraph ${i}: ${"Detailed prose. ".repeat(90)}`.trimEnd()).join(
    "\n\n",
  );
  const result = await translateOutput(text, {
    config,
    complete: (context) => {
      const source = context.messages[0].content[0].text;
      calls.set(source, (calls.get(source) ?? 0) + 1);
      return source.includes("Paragraph 2:") && calls.get(source) === 1
        ? answer("", { stopReason: "length" })
        : answer(source);
    },
  });
  assert.equal(result.status, "translated", result.error);
  assert.equal(result.text, text);
  assert.ok(calls.size > 1);
  assert.equal([...calls.values()].filter((n) => n === 2).length, 1);
  assert.ok([...calls.values()].every((n) => n <= 2));
});
