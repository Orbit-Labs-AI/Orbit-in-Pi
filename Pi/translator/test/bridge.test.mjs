import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { runBridge } from "../claude-code/bridge.mjs";
import { LANGUAGE_INSTRUCTION } from "../shared/core.mjs";
import { CONTRACT, readRecords } from "../shared/history.mjs";
import { setup, input, translated, marker, finish } from "./fixtures/bridge.mjs";
import { CHINESE_ARTIFACT_ANSWER, CHINESE_STORAGE_ANSWER } from "./fixtures/language-gates.mjs";

test("Claude worker applies only Claude host defaults below session overrides", async (t) => {
  setup(t, {
    enabled: false,
    outputEnabled: false,
    thinkingLevel: "low",
    hosts: {
      pi: { enabled: false, thinkingLevel: "max" },
      claude: { enabled: true, outputEnabled: true, thinkingLevel: "high" },
    },
  });
  const result = await runBridge({ operation: "config", modes: { thinkingLevel: "medium" } });
  assert.equal(result.config.enabled, true);
  assert.equal(result.config.outputEnabled, true);
  assert.equal(result.config.thinkingLevel, "medium");
  assert.equal((await runBridge(input)).status, "prepared");
});

for (const display of [
  { kind: "tool", id: "toolu_question" },
  { kind: "agent", id: "child-a" },
])
  test(`Claude display identities restore without forged transcript rows: ${display.kind}`, async (t) => {
    const f = setup(t, { outputEnabled: true });
    const p = await runBridge({
      operation: "output",
      sessionId: "session-a",
      model: "sonnet",
      text: "The report is ready.",
      agentId: "child-a",
      turnId: "child-turn",
      display,
    });
    const result = await finish(p, "报告已就绪。");
    assert.equal(result.status, "translated");
    assert.deepEqual(result.data.display, display);
    const restored = await runBridge({ operation: "rows", sessionId: "session-a", parts: true });
    assert.deepEqual(restored.rows, [
      {
        display,
        direction: "output",
        original: "The report is ready.",
        translated: "报告已就绪。",
        turnId: "child-turn",
      },
    ]);
    assert.ok(readRecords(f.journal).every((row) => !row.linkedRow));
    process.env.TRANSLATOR_NO_PERSIST = "1";
    assert.deepEqual((await runBridge({ operation: "rows", sessionId: "session-a" })).rows, []);
  });

test("all task and selection identities survive one session restore, including input/output and later turns", async (t) => {
  setup(t, { outputEnabled: true });
  const expected = [];
  for (const [kind, id, direction, turnId] of [
    ["tool", "toolu_question-a", "output", "question-a"],
    ["tool", "toolu_question-b", "output", "question-b"],
    ["agent", "child-a", "output", "turn-a"],
    ["agent", "child-b", "output", "turn-b"],
    ["agent", "child-a", "output", "turn-c"],
    ["tool", "toolu_launch", "input", "spawn-a"],
  ]) {
    const display = { kind, id },
      original = direction === "input" ? "请检查。" : "The report is ready.";
    const translated = direction === "input" ? "Please check." : "报告已就绪。";
    const p = await runBridge({
      operation: direction,
      sessionId: "session-a",
      model: "sonnet",
      text: original,
      turnId,
      display,
      source: direction === "input" ? "agent.spawn" : undefined,
    });
    assert.equal((await finish(p, translated)).status, "translated");
    expected.push({ display, direction, original, translated, turnId });
  }
  const restored = await runBridge({ operation: "rows", sessionId: "session-a", parts: true });
  assert.deepEqual(restored.rows, expected);
  assert.deepEqual(restored.recall, [], "A task original is not composer history");
});

test("delegated input translations cannot rewrite human history or supply composer recall", async (t) => {
  const f = setup(t),
    old = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = join(f.dir, "claude");
  t.after(() => {
    if (old === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = old;
  });
  for (const source of ["agent.spawn", "session.send", "subagent"]) {
    const p = await runBridge({
      ...input,
      text: `请继续${source === "subagent" ? "任务" : "检查"}。`,
      modes: {},
      source,
    });
    if (p.status === "prepared") await finish(p, "Please continue.");
  }
  const human = await finish(await runBridge({ ...input, source: "composer" }));
  const at = Date.parse(human.data.completedAt);
  mkdirSync(join(f.dir, "claude"));
  const path = join(f.dir, "claude", "history.jsonl");
  const taskLine = JSON.stringify({ display: "Please continue.", sessionId: "session-a", timestamp: at + 1 });
  writeFileSync(
    path,
    taskLine + "\n" + JSON.stringify({ display: human.text, sessionId: "session-a", timestamp: at + 2 }) + "\n",
  );
  assert.deepEqual(await runBridge({ operation: "history" }), { status: "history", restored: 1 });
  const lines = readFileSync(path, "utf8").split("\n");
  assert.equal(lines[0], taskLine, "Genuine typed English must remain byte-identical");
  assert.equal(JSON.parse(lines[1]).display, input.text, "Actual human translation history still restores");
  const rows = await runBridge({ operation: "rows", sessionId: "session-a", parts: true });
  assert.deepEqual(
    rows.recall.map((r) => r.original),
    [input.text],
  );
});

test("native worker protects literals, records before completion, restores exactly, and shares versioned cache", async (t) => {
  const f = setup(t);
  const prepared = await runBridge(input);
  assert.equal(prepared.status, "prepared");
  assert.equal(prepared.request.model, "claude-opus-5-5", "The session's current model translates");
  assert.equal(prepared.request.effort, "medium");
  assert.equal(prepared.request.maxTokens, 32000);
  assert.equal(Object.hasOwn(prepared.request, "timeoutMs"), false, "No deadline unless timeoutMs is set");
  assert.equal(
    Object.hasOwn(prepared.continuation, "expiresAt"),
    false,
    "A set timeoutMs bounds each request, not the ticket",
  );
  assert.equal(prepared.request.tools, undefined);
  assert.equal(prepared.request.messages, undefined);
  assert.ok(!prepared.request.prompt.includes("tyop/中文.ts"));
  assert.equal(readRecords(f.journal).at(-1).status, "started");
  assert.equal(readRecords(f.journal).at(-1).model, "claude-code/claude-opus-5-5");
  assert.equal(existsSync(f.cache), false);
  const result = await finish(prepared, translated(prepared), { usage: { input_tokens: 4, output_tokens: 9 } });
  assert.equal(result.text, "Please check `tyop/中文.ts`; do not modify.\n\n" + LANGUAGE_INSTRUCTION);
  assert.equal(result.data.translated, "Please check `tyop/中文.ts`; do not modify.");
  assert.equal(result.data.contract, CONTRACT);
  assert.equal(result.data.model, "claude-code/claude-opus-5-5");
  assert.equal(result.data.thinkingLevel, "medium");
  assert.equal(result.data.requestId, readRecords(f.journal)[0].requestId);
  assert.equal(result.usage.output_tokens, 9);
  const cached = await runBridge({ ...input, model: "claude-sonnet-5-5", modes: {} });
  assert.equal(cached.status, "translated");
  assert.equal(cached.reused, true);
  assert.equal(cached.usage, undefined);
  assert.equal(cached.text, result.data.translated);
  assert.equal(
    cached.data.model,
    "claude-code/claude-opus-5-5",
    "A reused translation keeps the translator that produced it",
  );
  assert.equal(cached.data.thinkingLevel, "medium");
  assert.deepEqual(
    readRecords(f.journal).map((r) => r.status),
    ["started", "translated", "started", "translated"],
  );
});

for (const claudeBackend of ["native", "pi"])
  test(`${claudeBackend} explicit history replay needs no model even with automatic cache off`, async (t) => {
    const f = setup(t, { cacheEnabled: false, claudeBackend });
    const replay = {
      original: input.text,
      translated: "Please check `tyop/中文.ts`; do not modify.",
      requestId: randomUUID(),
      contract: "older-rules",
      model: "saved/model",
      thinkingLevel: "low",
    };
    for (const memoryOnly of [false, true]) {
      process.env.TRANSLATOR_NO_PERSIST = memoryOnly ? "1" : "0";
      const result = await runBridge(
        { ...input, model: null, replay },
        { complete: () => assert.fail("A recalled translation is replayed, not translated") },
      );
      assert.equal(result.status, "translated", result.error);
      assert.equal(result.reused, true);
      assert.equal(result.cachedFrom, replay.requestId);
      assert.equal(result.text, replay.translated + "\n\n" + LANGUAGE_INSTRUCTION);
      assert.equal(result.data.model, "saved/model");
      assert.equal(result.usage, undefined);
    }
    assert.equal(existsSync(f.cache), false);
    assert.deepEqual(
      readRecords(f.journal).map((row) => row.status),
      ["started", "translated"],
    );
  });

test("recalled input respects input-off, cancellation and exact source/literal matching", async (t) => {
  setup(t, { cacheEnabled: false });
  const replay = {
    original: input.text,
    translated: "Please check `tyop/中文.ts`; do not modify.",
    requestId: randomUUID(),
  };
  assert.equal((await runBridge({ ...input, replay, modes: { enabled: false } })).status, "skipped");
  const signal = AbortSignal.abort(new Error("cancelled"));
  assert.equal((await runBridge({ ...input, replay }, { signal })).status, "cancelled");
  for (const value of [
    { ...replay, original: "a different original" },
    { ...replay, translated: "Missing the literal" },
    { ...replay, translated: "" },
  ]) {
    assert.equal(
      (await runBridge({ ...input, replay: value })).status,
      "prepared",
      "Invalid replay falls back to one fresh translation",
    );
  }
});

test("native output is independent, display-only, and never populates input cache", async (t) => {
  const f = setup(t, { enabled: false, outputEnabled: true, claudeModel: "sonnet", thinkingLevel: "high" });
  const p = await runBridge({
    operation: "output",
    sessionId: "session-a",
    model: "claude-opus-5-5",
    text: "Read `src.ts`.",
  });
  assert.equal(p.request.model, "sonnet", "claudeModel pins the translator over the session model");
  assert.equal(p.request.effort, "high");
  assert.match(p.request.system, /response translator/);
  const result = await finish(p, p.request.prompt.replace("Read", "阅读"));
  assert.equal(result.status, "translated");
  assert.equal(result.data.submitted, undefined);
  assert.equal(result.data.direction, "output");
  assert.equal(existsSync(f.cache), false);
});

for (const claudeBackend of ["native", "pi"])
  test(`${claudeBackend} entirely Chinese output bypasses completion, journals and cache`, async (t) => {
    const f = setup(t, { outputEnabled: true, claudeBackend });
    for (const text of [
      "已经是中文。",
      "已完成，PR #3 已合并。",
      "已读取 `src/组件.ts`.",
      "汉字扩展：\u{20000}",
      CHINESE_ARTIFACT_ANSWER,
      CHINESE_STORAGE_ANSWER,
    ]) {
      const result = await runBridge({ operation: "output", sessionId: "session-a", model: null, text });
      assert.deepEqual(result, { status: "skipped", text });
    }
    assert.deepEqual(readdirSync(f.dir), ["config.json"], "Bypasses write no sidecars or shared history");
  });

// The destination, code and recognized bare Chinese filename are all masked up front.
const assertMasked = (prompt) => {
  assert.equal(prompt.includes("./资料/说明.md"), false);
  assert.equal(prompt.includes("echo 中文"), false);
  assert.equal(prompt.includes("报告.md"), false);
};
for (const claudeBackend of ["native", "pi"])
  test(`${claudeBackend} English output preserves Chinese filenames, destinations and code`, async (t) => {
    const f = setup(t, { outputEnabled: true, claudeBackend });
    const text = 'Read 报告.md and [guide](./资料/说明.md "中文标题") and `echo 中文`.';
    const translate = (text) => text.replace("Read", "读取").replaceAll(" and ", " 和 ").replace("guide", "指南");
    const request = { operation: "output", sessionId: "session-a", model: "claude-opus-5-5", text };
    let result;
    if (claudeBackend === "native") {
      const prepared = await runBridge(request);
      assert.equal(prepared.status, "prepared");
      assertMasked(prepared.request.prompt);
      result = await finish(prepared, translate(prepared.request.prompt));
    } else {
      result = await runBridge(request, {
        complete: (context) => {
          const masked = context.messages[0].content[0].text;
          assertMasked(masked);
          return { stopReason: "stop", content: [{ type: "text", text: translate(masked) }] };
        },
      });
    }
    assert.equal(result.status, "translated", result.error);
    assert.equal(result.text, translate(text));
    assert.equal(result.data.submitted, undefined);
    assert.equal(existsSync(f.cache), false);
    assert.deepEqual(
      readRecords(f.journal).map((r) => r.status),
      ["started", "translated"],
    );
  });

test("native translation follows the session model and fails closed without one", async (t) => {
  const f = setup(t, { cacheEnabled: false });
  assert.equal((await runBridge({ ...input, model: "claude-sonnet-5-5" })).request.model, "claude-sonnet-5-5");
  assert.equal((await runBridge({ ...input, model: " claude-opus-5-5[1m] " })).request.model, "claude-opus-5-5[1m]");
  for (const model of [null, "", "  ", 42]) {
    const result = await runBridge({ ...input, model });
    assert.equal(result.status, "failed");
    assert.match(result.error, /session model is unavailable/);
    assert.equal(result.text, undefined, "No session model blocks the prompt");
    assert.equal(readRecords(f.journal).at(-1).status, "failed");
  }
  const { model: _, ...legacy } = input;
  const stale = await runBridge(legacy);
  assert.equal(stale.status, "failed");
  assert.match(stale.error, /restart Claude Code/, "A mod loaded before the update gets an actionable error");
  assert.equal(stale.text, undefined);
  assert.equal(existsSync(f.cache), false);
});

test("a pinned claudeModel translates even when the session model is unavailable", async (t) => {
  setup(t, { claudeModel: "claude-opus-5-5", thinkingLevel: "low" });
  const p = await runBridge({ ...input, model: undefined });
  assert.equal(p.request.model, "claude-opus-5-5");
  assert.equal(p.request.effort, "low");
  assert.equal((await finish(p)).data.thinkingLevel, "low");
});

// Every API response/transport failure and request deadline gets one fallback;
// local faults and explicit cancellation never do.
for (const [name, response, retried, error] of [
  [
    "API failure",
    { isAnswered: false, reason: "api-error", status: 401, error: "authentication_failed" },
    true,
    "Claude translation api-error (401 authentication_failed) on sonnet after claude-opus-5-5",
  ],
  [
    "local configuration failure",
    { isAnswered: false, reason: "local-error", detail: "model not allowed" },
    false,
    "Claude translation local-error (model not allowed)",
  ],
  [
    "unavailable model",
    { isAnswered: false, reason: "api-error", status: 529, error: "server_error" },
    true,
    "Claude translation api-error (529 server_error) on sonnet after claude-opus-5-5",
  ],
  [
    "rate limit",
    { isAnswered: false, reason: "api-error", status: 429, error: "rate_limit_error" },
    true,
    "Claude translation api-error (429 rate_limit_error) on sonnet after claude-opus-5-5",
  ],
  [
    "rejected request",
    { isAnswered: false, reason: "api-error", status: null, detail: "model not allowed\nsecond line" },
    true,
    "Claude translation api-error (model not allowed) on sonnet after claude-opus-5-5",
  ],
  ["deadline", { isAnswered: false, reason: "timeout" }, true, "Translation timed out"],
  ["cancellation", { isAnswered: false, reason: "aborted" }, false],
  ["empty reply", { isAnswered: false, reason: "empty-reply" }, true],
  ["missing response", { isAnswered: false }, false],
]) {
  test(`native ${name} blocks submission and caching`, async (t) => {
    const f = setup(t);
    const p = await runBridge(input);
    let result = await finish(p, "", response);
    if (retried) {
      assert.equal(result.status, "prepared", "Asked once more of another model family");
      assert.equal(result.request.model, "sonnet");
      result = await finish(result, "", response);
    }
    assert.equal(result.status, name === "cancellation" ? "cancelled" : "failed");
    if (error) assert.equal(result.error, error);
    assert.equal(result.text, undefined);
    assert.equal(existsSync(f.cache), false);
    assert.equal(readRecords(f.journal).at(-1).status, result.status);
  });
}

// A reply without its end sentinel was cut short (a model's safeguards can stop
// one partway, and model.complete hides why): it is asked once more of another
// model family, and that answer is final.
const cutShort = (p, usage = { input_tokens: 5, output_tokens: 3 }) =>
  runBridge({
    operation: "finish",
    sessionId: "session-a",
    continuation: JSON.parse(JSON.stringify(p.continuation)),
    response: { isAnswered: true, text: "Please che", usage },
  });

for (const operation of ["input", "output"])
  test(`native ${operation} cut short asks a fallback model once, which translates`, async (t) => {
    const f = setup(t, { outputEnabled: true, timeoutMs: 20000 });
    const p = await runBridge({ ...input, operation, text: operation === "input" ? input.text : "Read 报告.md." });
    const retry = await cutShort(p);
    assert.equal(retry.status, "prepared", "A reply without its marker is asked again");
    assert.equal(retry.request.model, "sonnet", "Another model family answers it");
    assert.equal(retry.request.prompt, p.request.prompt, "The same masked source");
    assert.equal(retry.request.effort, p.request.effort);
    assert.equal(retry.request.timeoutMs, 20000, "The retry has its own deadline");
    assert.notEqual(marker(retry), marker(p), "A fresh end sentinel");
    assert.ok(retry.request.system.endsWith(`${marker(retry)} exactly once, as the final text.`));
    assert.deepEqual(
      readRecords(f.journal).map((r) => r.status),
      ["started"],
      "Nothing is recorded until the answer is final",
    );
    const result = await finish(retry, operation === "input" ? translated(retry) : retry.request.prompt, {
      usage: { input_tokens: 7, output_tokens: 11 },
    });
    assert.equal(result.status, "translated", result.error);
    assert.equal(result.data.model, "claude-code/sonnet", "The record names the model that translated");
    assert.equal(result.data.fallbackFrom, "claude-code/claude-opus-5-5");
    assert.deepEqual(result.usage, { input_tokens: 12, output_tokens: 14 }, "Usage counts both replies");
    assert.deepEqual(
      readRecords(f.journal).map((r) => r.status),
      ["started", "translated"],
    );
    if (operation === "input") assert.equal(readRecords(f.cache).at(-1).model, "claude-code/sonnet");
  });

test("a fallback cut short as well fails without a third request, naming both models", async (t) => {
  const f = setup(t);
  const retry = await cutShort(await runBridge(input));
  const result = await cutShort(retry);
  assert.equal(result.status, "failed");
  assert.equal(result.request, undefined, "One fallback at most");
  assert.equal(
    result.error,
    "Translation incomplete: the reply stopped before its completion marker (claude-opus-5-5, then sonnet)",
  );
  assert.equal(result.text, undefined);
  assert.equal(existsSync(f.cache), false);
  assert.deepEqual(
    readRecords(f.journal).map((r) => [r.status, r.model, r.fallbackFrom]),
    [
      ["started", "claude-code/claude-opus-5-5", undefined],
      ["failed", "claude-code/sonnet", "claude-code/claude-opus-5-5"],
    ],
  );
});

for (const [model, fallback] of [
  ["sonnet", "haiku"],
  ["claude-sonnet-5-5[1m]", "haiku"],
  ["haiku", "sonnet"],
  ["claude-haiku-5-5", "sonnet"],
  ["us.anthropic.claude-opus-5-5-v1:0", "sonnet"],
]) {
  test(`a ${model} reply cut short falls back to ${fallback}`, async (t) => {
    setup(t);
    assert.equal((await cutShort(await runBridge({ ...input, model, modes: {} }))).request.model, fallback);
  });
}

for (const operation of ["input", "output"])
  for (const [name, change] of [
    ["omitted literal", () => "Literal omitted."],
    ["duplicated literal", (p) => p.request.prompt + p.continuation.prepared.parts[0].literals.literals[0].token],
    ["corrupt literal", (p) => p.request.prompt.replace("__PT_", "__BROKEN_")],
    ["duplicate completion marker", (p) => p.request.prompt + marker(p)],
  ]) {
    test(`native ${operation} ${name} fails immediately after one completion`, async (t) => {
      const f = setup(t, { outputEnabled: true });
      const p = await runBridge({ ...input, operation, text: operation === "input" ? input.text : "Read 报告.md." });
      assert.equal(p.status, "prepared");
      const result = await finish(p, change(p));
      assert.equal(result.status, "failed");
      assert.equal(result.text, undefined);
      assert.equal(result.request, undefined, "A failed completion must not prepare a repair call");
      assert.equal(result.continuation, undefined);
      assert.equal(existsSync(f.cache), false);
      assert.deepEqual(
        readRecords(f.journal).map((r) => r.status),
        ["started", "failed"],
      );
    });
  }

for (const operation of ["input", "output"])
  for (const failure of ["empty", "missing-marker", "transport", "timeout", "http-400"]) {
    test(`native ${operation}: ${failure} has exactly two attempts, success or failure`, async (t) => {
      setup(t, { outputEnabled: true, cacheEnabled: false });
      for (const recover of [true, false]) {
        let calls = 0;
        let prepared = await runBridge({
          ...input,
          operation,
          text: operation === "input" ? input.text : "Read 报告.md.",
        });
        const fail = (p) => {
          const response =
            failure === "empty"
              ? { isAnswered: true, text: "\n" + marker(p) }
              : failure === "missing-marker"
                ? { isAnswered: true, text: "Partial reply" }
                : {
                    isAnswered: false,
                    reason: failure === "timeout" ? "timeout" : "api-error",
                    status: failure === "http-400" ? 400 : null,
                  };
          calls++;
          return runBridge({
            operation: "finish",
            sessionId: input.sessionId,
            continuation: prepared.continuation,
            response,
          });
        };
        prepared = await fail(prepared);
        assert.equal(prepared.status, "prepared");
        assert.deepEqual(prepared.attemptsRemaining, [1]);
        let result;
        if (recover) {
          calls++;
          result = await finish(prepared, prepared.request.prompt);
        } else result = await fail(prepared);
        assert.equal(calls, 2);
        assert.equal(result.status, recover ? "translated" : "failed");
        assert.equal(result.requests, undefined, "No third request or repair");
        if (!recover) assert.equal(result.text, undefined);
      }
    });
  }

test("native cap correction consumes the retry budget even when its next API response fails", async (t) => {
  setup(t);
  const prepared = await runBridge(input);
  const result = await finish(prepared, "", { isAnswered: false, reason: "api-error", status: 500, attempts: 2 });
  assert.equal(result.status, "failed");
  assert.equal(result.requests, undefined);
});

for (const operation of ["input", "output"])
  test(`native ${operation} masks Chinese filenames, paths and identifiers and accepts one finished reply without a language recheck`, async (t) => {
    const f = setup(t, { outputEnabled: true, cacheEnabled: false });
    const literals = [
      "报告.md",
      "src/组件.ts",
      String.raw`C:\资料\报告.docx`,
      "用户表_v2",
      "LABEL=中文",
      "配置-e\u0301.json",
    ];
    const source = `${operation === "input" ? "请检查" : "Read"} ${literals.join(" ")} 报告.md`;
    for (const lead of ["Still English", "残留中文 Please 检查"]) {
      const p = await runBridge({ ...input, operation, text: source, modes: {} });
      assert.equal(p.status, "prepared");
      for (const literal of literals)
        assert.equal(p.request.prompt.includes(literal), false, `${literal} never reaches the native completion`);
      const tokens = p.request.prompt.match(/__PT_[a-f0-9]{8}_\d+__/gu);
      assert.equal(tokens.length, literals.length + 1, "Repeated literal occurrences each have their own marker");
      const result = await finish(p, `${lead} ${tokens.join(" ")}`);
      assert.equal(result.status, "translated", result.error);
      assert.equal(result.text, `${lead} ${literals.join(" ")} 报告.md`);
      assert.equal(result.request, undefined, "One completion is final, even if its prose is in the wrong language");
      assert.equal(Object.hasOwn(result, "repaired"), false);
      assert.equal(Object.hasOwn(result.data, "repaired"), false);
    }
    assert.deepEqual(
      readRecords(f.journal).map((r) => r.status),
      ["started", "translated", "started", "translated"],
    );
  });

test("native residual Chinese is accepted and cached without a second semantic check", async (t) => {
  const f = setup(t);
  const p = await runBridge(input);
  const text = translated(p).replace("Please check", "Please 检查");
  const result = await finish(p, text);
  assert.equal(result.status, "translated", result.error);
  assert.equal(result.data.translated, "Please 检查 `tyop/中文.ts`; do not modify.");
  assert.equal(Object.hasOwn(result.data, "repaired"), false);
  assert.deepEqual(
    readRecords(f.journal).map((r) => r.status),
    ["started", "translated"],
  );
  assert.equal(readRecords(f.cache).at(-1).translated, result.data.translated);
  const cached = await runBridge(input);
  assert.equal(cached.status, "translated");
  assert.equal(cached.text, result.text);
  assert.equal(cached.reused, true);
  assert.equal(cached.request, undefined, "Cache reuse performs no model call or language review");
});

for (const claudeBackend of ["native", "pi"])
  test(`${claudeBackend} literal-only input and output bypass completion and storage`, async (t) => {
    const f = setup(t, { outputEnabled: true, claudeBackend });
    let calls = 0;
    for (const operation of ["input", "output"])
      for (const text of [
        "报告.md",
        "src/组件.ts",
        String.raw`C:\资料\报告.docx`,
        "用户表_v2 LABEL=中文",
        "`English 中文`",
        "./资料/说明.md 报告.md",
      ]) {
        const result = await runBridge(
          { operation, sessionId: "session-a", model: null, text },
          {
            complete: () => {
              calls++;
              assert.fail("Literal-only text must never call a model");
            },
          },
        );
        assert.deepEqual(result, { status: "skipped", text });
      }
    assert.equal(calls, 0);
    assert.deepEqual(readdirSync(f.dir), ["config.json"], "Literal-only bypasses write no journal or cache");
  });
