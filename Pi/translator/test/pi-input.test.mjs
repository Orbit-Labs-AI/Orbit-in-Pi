import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createInputHandler, ENTRY_TYPE } from "../pi/input.mjs";
import { translationModel, translationReasoning } from "../pi/model.mjs";
import { ENGLISH_ARTIFACT_PROMPT } from "./fixtures/language-gates.mjs";
import { dir, harness } from "./fixtures/pi-input.mjs";

test("Pi literal-only Han bypasses before config, history, trace and model work", async () => {
  const never = () => assert.fail("A literal-only input must not read config or write a trace");
  const handle = createInputHandler({ appendEntry: never }, { getConfig: never });
  for (const text of [
    "Read 报告.md",
    "Read src/组件.ts",
    "Read [guide](./资料/说明.md)",
    "`echo 中文`",
    '```js\nconst label = "中文";\n```',
    ENGLISH_ARTIFACT_PROMPT,
    "报告.md",
    "src/组件.ts",
    String.raw`C:\资料\报告.docx`,
    "用户表_v2 LABEL=中文",
  ]) {
    assert.deepEqual(await handle({ text, source: "interactive" }, {}), { action: "continue" }, text);
  }
});

test("Pi replaces the prompt, preserves images, and appends its card only after the delivered user row", async () => {
  const h = harness();
  const images = [{ type: "image", data: "test", mimeType: "image/png" }];
  const result = await h.handler({ text: "请检查", source: "interactive", images }, h.ctx);
  assert.deepEqual(result, { action: "transform", text: "Please check.", images });
  assert.equal(h.entries.length, 0);
  assert.equal(h.notifications.length, 0);
  h.deliver(result);
  assert.deepEqual(h.timeline, ["user", "card"]);
  assert.equal(h.entries.length, 1);
  assert.equal(h.entries[0][1].userMessageId, h.branch[0].id);
  assert.ok(h.entries[0][1].deliveredAt);
  assert.equal(h.entries[0][0], ENTRY_TYPE);
  assert.equal(h.entries[0][1].original, "请检查");
  assert.equal(h.entries[0][1].translated, "Please check.");
  assert.equal(h.entries[0][1].status, "translated");
  assert.equal(h.entries[0][1].imageCount, 1);
  assert.ok(h.entries[0][1].requestId);
  assert.ok(h.entries[0][1].receivedAt);
  assert.ok(h.entries[0][1].completedAt);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].context.tools, undefined);
  assert.equal(h.calls[0].options.reasoning, "medium", "Translation thinks at medium, not the session level");
  assert.match(h.statuses[0][1], /Ctrl\+Alt\+C/);
  assert.doesNotMatch(h.statuses[0][1], /translate-cancel/);
  assert.equal(h.entries[0][1].model, "test/translator");
  assert.equal(h.entries[0][1].thinkingLevel, "medium");
  assert.deepEqual(h.statuses.at(-1), [ENTRY_TYPE, undefined]);
});

test("Pi input masks bare filenames and paths in one call without rechecking residual Chinese", async () => {
  const h = harness();
  const literals = ["报告.md", "src/组件.ts", String.raw`C:\资料\说明.md`, "用户表_v2", "LABEL=中文"];
  const text = `请检查 ${literals.join(" ")} 报告.md`;
  h.ctx.modelRegistry.streamSimple = (_model, context) => {
    h.calls.push(context);
    const masked = context.messages[0].content[0].text;
    for (const literal of literals) assert.equal(masked.includes(literal), false);
    return {
      result: async () => ({
        stopReason: "stop",
        content: [{ type: "text", text: masked.replace("请检查", "Please 检查") }],
      }),
    };
  };
  const result = await h.handler({ text, source: "interactive" }, h.ctx);
  assert.equal(result.action, "transform");
  assert.equal(result.text, text.replace("请检查", "Please 检查"));
  h.deliver(result);
  assert.equal(h.entries[0][1].translated, result.text);
  assert.equal(h.calls.length, 1, "The finished reply is not sent for repair");
});

test("no model call or UI card for English, commands, or extension messages", async () => {
  const h = harness();
  for (const event of [
    { text: "English", source: "interactive" },
    { text: "/review code", source: "interactive" },
    { text: "中文", source: "extension" },
  ]) {
    assert.deepEqual(await h.handler(event, h.ctx), { action: "continue" });
  }
  assert.equal(h.calls.length, 0);
  assert.equal(h.entries.length, 0);
  assert.equal(h.statuses.length, 0);
});

test("provider failures warn and BLOCK the prompt; original is only UI metadata", async () => {
  const h = harness({ failure: true });
  assert.deepEqual(await h.handler({ text: "请检查", source: "interactive" }, h.ctx), { action: "handled" });
  assert.equal(h.entries.length, 1);
  assert.equal(h.entries[0][1].original, "请检查");
  assert.equal(h.entries[0][1].translated, undefined);
  assert.match(h.notifications[0][0], /NOT sent/);
  assert.equal(h.notifications[0][1], "warning");
  assert.deepEqual(h.statuses.at(-1), [ENTRY_TYPE, undefined]);
});

test("RPC users see both the original and translation without expanding anything", async () => {
  const h = harness({ mode: "rpc" });
  const result = await h.handler({ text: "请检查", source: "rpc" }, h.ctx);
  assert.equal(h.notifications.length, 0, "No success notification at translation completion");
  h.deliver(result);
  assert.match(h.notifications[0][0], /Original prompt:\n请检查/);
  assert.match(h.notifications[0][0], /English translation:\nPlease check/);
});

test("steering and follow-up input are translated, not bypassed, and keep their card", async () => {
  for (const streamingBehavior of ["steer", "followUp"]) {
    const h = harness();
    const result = await h.handler({ text: "请检查", source: "interactive", streamingBehavior }, h.ctx);
    assert.equal(result.action, "transform");
    assert.equal(h.entries.length, 0, "No original while translated input waits in either queue");
    h.handler.messageStart({ message: { role: "toolResult", content: [] } }, h.ctx);
    assert.equal(h.entries.length, 0, "Tool chatter cannot publish queued originals");
    h.deliver(result);
    assert.equal(h.entries.length, 1);
    assert.equal(h.entries[0][0], ENTRY_TYPE);
    assert.equal(h.entries[0][1].original, "请检查");
    assert.equal(h.entries[0][1].translated, "Please check.");
    assert.equal(h.entries[0][1].streamingBehavior, streamingBehavior);
  }
});

test("model override comes from the shared config without changing the main model", async () => {
  writeFileSync(process.env.TRANSLATOR_CONFIG, JSON.stringify({ provider: "other", model: "fast" }));
  try {
    const h = harness();
    await h.handler({ text: "请检查", source: "interactive" }, h.ctx);
    assert.deepEqual(h.calls[0].model, { provider: "other", id: "fast" });
    assert.equal(h.ctx.model.id, "translator");
  } finally {
    rmSync(process.env.TRANSLATOR_CONFIG);
  }
});

test("translation follows the current session model, including after a model switch", async () => {
  writeFileSync(process.env.TRANSLATOR_CONFIG, JSON.stringify({ cacheEnabled: false, thinkingLevel: "high" }));
  try {
    const h = harness();
    h.deliver(await h.handler({ text: "请检查", source: "interactive" }, h.ctx));
    h.ctx.model = {
      provider: "openai",
      id: "gpt-6-astra",
      reasoning: true,
      thinkingLevelMap: { xhigh: "xhigh", max: "max" },
    };
    h.deliver(await h.handler({ text: "请检查", source: "interactive" }, h.ctx));
    h.ctx.model = { provider: "local", id: "plain" };
    h.deliver(await h.handler({ text: "请检查", source: "interactive" }, h.ctx));
    assert.deepEqual(
      h.calls.map((c) => [`${c.model.provider}/${c.model.id}`, c.options.reasoning]),
      [
        ["test/translator", "high"],
        ["openai/gpt-6-astra", "high"],
        ["local/plain", undefined],
      ],
    );
    assert.deepEqual(
      h.entries.map(([, data]) => data.thinkingLevel),
      ["high", "high", "off"],
    );
  } finally {
    rmSync(process.env.TRANSLATOR_CONFIG);
  }
});

test("after a refusal Pi asks the newest model of another family from the same provider", () => {
  const ctx = (id, available) => ({
    model: { provider: "p", id },
    modelRegistry: { getAvailable: () => available.map((m) => ({ provider: "p", id: m })) },
  });
  const pick = (id, available) => translationModel(ctx(id, available), {}, true).id;
  assert.equal(
    pick("claude-opus-5-5", ["claude-sonnet-4-20250514", "claude-sonnet-4-5-20250929", "claude-3-7-sonnet-20250219"]),
    "claude-sonnet-4-5-20250929",
  );
  assert.equal(pick("claude-opus-5-5", ["claude-sonnet-4-5-20250929", "claude-sonnet-4-6"]), "claude-sonnet-4-6");
  assert.equal(
    pick("claude-sonnet-4-6", ["claude-3-5-haiku-20241022", "claude-haiku-4-5-20251001", "claude-sonnet-5-5"]),
    "claude-haiku-4-5-20251001",
  );
  assert.throws(() => pick("claude-opus-5-5", ["claude-opus-4-1"]), /no sonnet model of p is available/);
});

test("thinking level is clamped to the model's supported levels like Pi's own", () => {
  const model = (thinkingLevelMap) => ({ reasoning: true, thinkingLevelMap });
  assert.equal(translationReasoning({ reasoning: false }, "medium"), undefined);
  assert.equal(translationReasoning(model(undefined), "medium"), "medium");
  assert.equal(translationReasoning(model(undefined), "max"), "high", "max/xhigh need an explicit mapping");
  assert.equal(translationReasoning(model({ max: "max" }), "max"), "max");
  assert.equal(translationReasoning(model({ xhigh: "xhigh" }), "max"), "xhigh");
  assert.equal(translationReasoning(model({ medium: null }), "medium"), "high", "Nearest supported level above first");
  assert.equal(translationReasoning(model({ medium: null, high: null }), "medium"), "low", "Then the nearest below");
  assert.equal(
    translationReasoning(model({ minimal: null, low: null, medium: null, high: null }), "low"),
    undefined,
    "Only off left: no reasoning option",
  );
});

test("an already-aborted host turn signal blocks input (not proof of SDK abort during preprocessing)", async () => {
  const h = harness();
  h.ctx.signal = AbortSignal.abort();
  const result = await h.handler({ text: "请检查", source: "interactive" }, h.ctx);
  assert.equal(result.action, "handled");
  assert.equal(h.calls.length, 0);
});

test("invalidated context getters, including hasUI in finally, cannot escape the handler", async () => {
  const h = harness();
  const started = Promise.withResolvers(),
    response = Promise.withResolvers();
  h.ctx.modelRegistry.streamSimple = () => {
    started.resolve();
    return { result: () => response.promise };
  };
  const pending = h.handler({ text: "请检查", source: "interactive" }, h.ctx);
  await started.promise;
  for (const key of ["sessionManager", "hasUI", "ui", "mode"]) {
    Object.defineProperty(h.ctx, key, {
      get() {
        throw new Error("Context invalidated");
      },
    });
  }
  response.resolve({ stopReason: "stop", content: [{ type: "text", text: "Please check." }] });
  assert.deepEqual(await pending, { action: "handled" });
  assert.deepEqual(h.entries, [], "No late save or fallback failure entry through an invalidated runtime");
});

test("changing session identity or ID blocks late translation metadata", async () => {
  for (const change of ["identity", "id"]) {
    const h = harness();
    const started = Promise.withResolvers(),
      response = Promise.withResolvers();
    h.ctx.modelRegistry.streamSimple = () => {
      started.resolve();
      return { result: () => response.promise };
    };
    const pending = h.handler({ text: "请检查", source: "interactive" }, h.ctx);
    await started.promise;
    if (change === "identity") h.ctx.sessionManager = { ...h.ctx.sessionManager };
    else h.ctx.sessionManager.getSessionId = () => "replacement-session";
    response.resolve({ stopReason: "stop", content: [{ type: "text", text: "Please check." }] });
    assert.deepEqual(await pending, { action: "handled" });
    assert.deepEqual(h.entries, []);
  }
});

test("owned cancellation blocks even a translator ignoring AbortSignal, without cancelling the next input", async () => {
  const h = harness();
  const started = Promise.withResolvers(),
    response = Promise.withResolvers();
  let signal;
  h.ctx.modelRegistry.streamSimple = (_model, _context, options) => {
    signal = options.signal;
    started.resolve();
    return { result: () => response.promise };
  };
  const pending = h.handler({ text: "请检查", source: "interactive" }, h.ctx);
  await started.promise;
  assert.equal(h.handler.cancel(), 1);
  assert.equal(signal.aborted, true);
  assert.deepEqual(await pending, { action: "handled" });
  assert.equal(h.entries.at(-1)[1].status, "cancelled");
  response.resolve({ stopReason: "stop", content: [{ type: "text", text: "Please check." }] });
  assert.deepEqual(await h.handler({ text: "English", source: "interactive" }, h.ctx), { action: "continue" });
  assert.equal(h.entries.length, 1, "Late provider success must not be saved");
  assert.equal(h.handler.cancel(), 0);
});

test("UI and runtime exceptions cannot trigger Pi's default fail-open behavior", async () => {
  const h = harness();
  h.ctx.ui.setStatus = () => {
    throw new Error("UI failure");
  };
  h.ctx.ui.notify = () => {
    throw new Error("UI failure");
  };
  const result = await h.handler({ text: "请检查", source: "interactive" }, h.ctx);
  assert.equal(result.action, "handled");
});

test("display persistence failure after delivery cannot undo submission or claim the prompt was not sent", async () => {
  const h = harness();
  h.handler = createInputHandler({
    appendEntry: () => {
      throw new Error("Session closed");
    },
  });
  const result = await h.handler({ text: "请检查", source: "interactive" }, h.ctx);
  assert.equal(result.action, "transform");
  h.deliver(result);
  assert.match(h.notifications.at(-1)[0], /Prompt sent; original display unavailable/);
  assert.equal(h.entries.length, 0);
});

test("trace storage failure blocks before making a translation or main request", async () => {
  const h = harness();
  const path = join(dir, "trace-storage-test");
  writeFileSync(path, "Not a directory");
  h.ctx.sessionManager.getSessionFile = () => join(path, "session.jsonl");
  const result = await h.handler({ text: "请检查", source: "interactive" }, h.ctx);
  assert.equal(result.action, "handled");
  assert.equal(h.calls.length, 0);
  assert.match(
    h.notifications[0][0],
    /^Prompt NOT sent: translation failed \(ENOTDIR: not a directory/,
    "The failure names its cause",
  );
});

test("tree navigation invalidates pending input without late entries and leaves the handler reusable", async () => {
  const h = harness();
  const started = Promise.withResolvers(),
    response = Promise.withResolvers();
  let signal;
  h.ctx.modelRegistry.streamSimple = (_model, _context, options) => {
    signal = options.signal;
    started.resolve();
    return { result: () => response.promise };
  };
  const pending = h.handler({ text: "请检查", source: "interactive" }, h.ctx);
  await started.promise;
  h.handler.invalidate();
  assert.equal(signal.aborted, true);
  assert.deepEqual(await pending, { action: "handled" });
  response.resolve({ stopReason: "stop", content: [{ type: "text", text: "Please check." }] });
  assert.deepEqual(h.entries, []);
  const result = await h.handler({ text: "请检查", source: "interactive" }, h.ctx);
  assert.deepEqual(result, { action: "transform", text: "Please check.", images: undefined });
  assert.equal(h.entries.length, 0);
  h.deliver(result);
  assert.equal(h.entries.length, 1);
});
