import assert from "node:assert/strict";
import test from "node:test";
import { createOutputHandler } from "../pi/output.mjs";
import { DEFAULTS, translateOutput } from "../shared/core.mjs";
import { CHINESE_ARTIFACT_ANSWER, CHINESE_STORAGE_ANSWER } from "./fixtures/language-gates.mjs";
import { modelCalls } from "./fixtures/model-calls.mjs";

const answer = {
  role: "assistant",
  stopReason: "stop",
  content: [
    { type: "thinking", thinking: "SECRET 中文思考" },
    { type: "text", text: "Public final answer." },
  ],
};
function harness(config = {}) {
  const calls = [],
    entries = [],
    notices = [],
    statuses = [];
  const ctx = {
    mode: "rpc",
    hasUI: true,
    model: { provider: "host", id: "main", reasoning: true },
    ui: { notify: (...args) => notices.push(args), setStatus: (...args) => statuses.push(args) },
    sessionManager: {
      getSessionId: () => "session",
      getSessionFile: () => undefined,
      getLeafId: () => "leaf",
      getBranch: () => entries,
    },
    modelRegistry: {
      find: (provider, id) => ({ provider, id }),
      streamSimple: (model, context, options) => {
        calls.push({ model, context, options });
        return { result: async () => ({ stopReason: "stop", content: [{ type: "text", text: "公开回答译文。" }] }) };
      },
    },
  };
  const pi = { appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }) };
  const handle = createOutputHandler(pi, {
    getConfig: () => ({ ...DEFAULTS, outputEnabled: true, ...config }),
    calls: modelCalls(pi),
    cancelKey: "Ctrl+Alt+C",
  });
  const event = { outcome: "completed", message: structuredClone(answer), messageEntryId: "message-1" };
  return { ctx, pi, handle, event, calls, entries, notices, statuses };
}

test("Pi output ignores unfinished/tool/non-assistant/empty answers and disabled output", async () => {
  const h = harness();
  for (const event of [
    { ...h.event, outcome: "aborted" },
    { ...h.event, message: { ...answer, role: "user" } },
    ...["error", "toolUse"].map((stopReason) => ({ ...h.event, message: { ...answer, stopReason } })),
    { ...h.event, message: { ...answer, content: [{ type: "text", text: "\n" }] } },
    { ...h.event, message: { ...answer, content: [...answer.content, { type: "toolCall" }] } },
  ])
    await h.handle(event, h.ctx);
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.entries, []);
  const off = harness({ outputEnabled: false });
  await off.handle(off.event, off.ctx);
  assert.deepEqual(off.calls, []);
});

test("Output off never reads the answer text or walks its branch", async () => {
  const h = harness({ outputEnabled: false });
  let texts = 0,
    branches = 0;
  h.event.message.content = [
    {
      type: "text",
      get text() {
        texts++;
        return "This is a long answer. ".repeat(1500);
      },
    },
  ];
  h.ctx.sessionManager.getBranch = () => {
    branches++;
    return [];
  };
  await h.handle(h.event, h.ctx);
  assert.deepEqual({ texts, branches }, { texts: 0, branches: 0 });
  assert.deepEqual(h.calls, []);
});

test("Pi output translates an answer cut at the token limit: it is the answer the person sees", async () => {
  const h = harness();
  await h.handle({ ...h.event, message: { ...answer, stopReason: "length" } }, h.ctx);
  assert.equal(h.calls.length, 1);
  assert.equal(h.entries.length, 1);
});

test("entirely Chinese Pi output skips before history, model, trace and UI work", async () => {
  const h = harness();
  const never = () => assert.fail("A language bypass must not read session history");
  h.ctx.sessionManager.getBranch = never;
  for (const text of [
    "已经是中文。",
    "已完成，PR #3 已合并。",
    "已读取 `src/组件.ts`.",
    "汉字扩展：\u{20000}",
    CHINESE_ARTIFACT_ANSWER,
    CHINESE_STORAGE_ANSWER,
  ]) {
    const event = {
      ...h.event,
      message: {
        ...answer,
        content: [
          { type: "text", text },
          { type: "text", text: "最后一行也是中文，见 `README.md`。" },
        ],
      },
    };
    const before = structuredClone(event);
    await h.handle(event, h.ctx);
    await h.handle(event, h.ctx);
    assert.deepEqual(event, before);
  }
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.entries, []);
  assert.deepEqual(h.notices, []);
  assert.deepEqual(h.statuses, []);
});

test("Pi literal-only output bypasses model, storage and UI in zero calls", async () => {
  const h = harness();
  const never = () => assert.fail("Literal-only output must not touch runtime state");
  h.ctx.sessionManager.getBranch = never;
  for (const text of ["报告.md", "src/组件.ts", "用户表_v2 LABEL=中文", String.raw`C:\资料\报告.docx`]) {
    const event = { ...h.event, message: { ...answer, content: [{ type: "text", text }] } };
    await h.handle(event, h.ctx);
    assert.equal(event.message.content[0].text, text);
  }
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.entries, []);
  assert.deepEqual(h.notices, []);
  assert.deepEqual(h.statuses, []);
});

test("Pi output with one English row is mixed, so it is translated without mutating the answer", async () => {
  const h = harness();
  h.event.message.content = [
    { type: "text", text: "已经是中文。" },
    { type: "text", text: "Final English row." },
  ];
  h.ctx.modelRegistry.streamSimple = (_model, context) => {
    h.calls.push(context);
    const masked = context.messages[0].content[0].text;
    assert.ok(!masked.includes("已经是中文"), "Existing Chinese never reaches the translator again");
    return {
      result: async () => ({
        stopReason: "stop",
        content: [{ type: "text", text: masked.replace("Final English row.", "公开回答译文。") }],
      }),
    };
  };
  const before = structuredClone(h.event);
  await h.handle(h.event, h.ctx);
  assert.equal(h.calls.length, 1);
  assert.deepEqual(h.event, before, "The answer itself is never changed");
  assert.equal(h.entries.at(-1).data.translated, "已经是中文。\n公开回答译文。");
});

test("Pi English output with Chinese resources translates only prose without mutating the answer", async () => {
  const h = harness();
  const text = 'Read 报告.md and [guide](./资料/说明.md "中文标题") and `echo 中文`.';
  h.event.message.content = [{ type: "text", text }];
  const translated = (value) => value.replace("Read", "读取").replaceAll(" and ", " 和 ").replace("guide", "指南");
  h.ctx.modelRegistry.streamSimple = (_model, context) => {
    h.calls.push(context);
    const masked = context.messages[0].content[0].text;
    // The destination, code and recognized bare Chinese filename all stay local.
    assert.equal(masked.includes("./资料/说明.md"), false);
    assert.equal(masked.includes("echo 中文"), false);
    assert.equal(masked.includes("报告.md"), false);
    return { result: async () => ({ stopReason: "stop", content: [{ type: "text", text: translated(masked) }] }) };
  };
  await h.handle(h.event, h.ctx);
  assert.equal(h.calls.length, 1);
  assert.equal(h.event.message.content[0].text, text);
  assert.equal(h.entries[0].data.translated, translated(text));
});

test("Pi output override/usage/preview does not leak thinking or replace the answer", async () => {
  const h = harness({ provider: "translation", model: "fast" });
  await h.handle(h.event, h.ctx);
  assert.deepEqual(h.calls[0].model, { provider: "translation", id: "fast" });
  assert.equal(h.ctx.model.id, "main");
  assert.ok(!JSON.stringify(h.calls).includes("SECRET"));
  assert.deepEqual(h.event.message, answer);
  assert.equal(h.calls[0].options.cacheRetention, "none");
  assert.equal(h.calls[0].options.maxRetries, 0);
  assert.match(h.notices[0][0], /not sent to model/);
  assert.equal(h.entries[0].data.original, "Public final answer.");
  assert.equal(h.entries[0].data.translated, "公开回答译文。");
  assert.deepEqual(h.statuses.at(-1), ["output-translation", undefined]);
});

test("Pi output translates a long answer in parts, records it once and clears its status", async () => {
  const h = harness();
  const text = Array.from({ length: 60 }, (_, i) => `Paragraph ${i} explains the reason and the result.`).join("\n\n");
  h.event.message.content = [{ type: "text", text }];
  h.ctx.modelRegistry.streamSimple = (model, context, options) => {
    h.calls.push({ model, context, options });
    const translated = context.messages[0].content[0].text.replaceAll("Paragraph", "段落");
    return { result: async () => ({ stopReason: "stop", content: [{ type: "text", text: translated }] }) };
  };
  await h.handle(h.event, h.ctx);
  assert.ok(h.calls.length > 1);
  assert.equal(
    new Set(h.calls.map((call) => call.options.sessionId)).size,
    h.calls.length,
    "Each part is an isolated request",
  );
  assert.deepEqual(
    h.entries.map((entry) => entry.data.status),
    ["translated"],
  );
  assert.equal(h.entries[0].data.translated, text.replaceAll("Paragraph", "段落"));
  assert.equal(h.entries[0].data.model, "host/main");
  assert.deepEqual(h.event.message.content, [{ type: "text", text }]);
  assert.deepEqual(h.statuses.at(-1), ["output-translation", undefined]);
});

test("Pi output accepts finished English in one call and clears its status without a language recheck", async () => {
  const h = harness();
  let calls = 0;
  h.ctx.modelRegistry.streamSimple = () => {
    calls++;
    return { result: async () => ({ stopReason: "stop", content: [{ type: "text", text: "Still English." }] }) };
  };
  await h.handle(h.event, h.ctx);
  assert.equal(calls, 1);
  assert.equal(h.entries[0].data.status, "translated");
  assert.equal(h.entries[0].data.translated, "Still English.");
  assert.deepEqual(h.statuses.at(-1), ["output-translation", undefined]);
  await h.handle(h.event, h.ctx);
  assert.equal(calls, 1, "Delivery deduplication does not semantically reconsider the completed translation");
  await h.handle({ ...h.event, messageEntryId: "message-2" }, h.ctx);
  assert.equal(calls, 2, "A different message gets exactly one new call");
  assert.deepEqual(h.statuses.at(-1), ["output-translation", undefined]);
});

test("Pi output deduplicates per message on the active branch, not other messages or abandoned branches", async () => {
  const h = harness();
  await h.handle(h.event, h.ctx);
  assert.equal(h.calls[0].model.id, "main", "The session's current model translates output");
  assert.equal(h.calls[0].options.reasoning, "medium");
  assert.equal(h.entries[0].data.model, "host/main");
  assert.equal(h.entries[0].data.thinkingLevel, "medium");
  await h.handle(h.event, h.ctx);
  assert.equal(h.calls.length, 1);
  await h.handle({ ...h.event, messageEntryId: "message-2" }, h.ctx);
  assert.equal(h.calls.length, 2);
  h.ctx.sessionManager.getBranch = () => [];
  await h.handle(h.event, h.ctx);
  assert.equal(h.calls.length, 3);
});

for (const failure of ["provider", "model", "journal", "preview", "config", "session-change"]) {
  test(`Pi output ${failure} failure never changes the completed main answer`, async () => {
    const h = harness();
    if (failure === "provider")
      h.ctx.modelRegistry.streamSimple = () => {
        throw new Error("offline");
      };
    if (failure === "model") h.ctx.model = undefined;
    if (failure === "journal")
      h.pi.appendEntry = () => {
        throw new Error("disk failure");
      };
    if (failure === "preview") {
      h.ctx.ui.notify = () => {
        throw new Error("UI gone");
      };
      h.ctx.ui.setStatus = () => {
        throw new Error("UI gone");
      };
    }
    if (failure === "config")
      h.handle = createOutputHandler(h.pi, {
        getConfig: () => {
          throw new Error("bad config");
        },
      });
    if (failure === "session-change") {
      const stream = h.ctx.modelRegistry.streamSimple;
      h.ctx.modelRegistry.streamSimple = (...args) => {
        h.ctx.sessionManager.getSessionId = () => "other";
        return stream(...args);
      };
    }
    await assert.doesNotReject(h.handle(h.event, h.ctx));
    assert.deepEqual(h.event.message, answer);
    assert.ok(!h.entries.some((e) => e.data.status === "translated"));
  });
}

test("output timeout and active cancellation are bounded even for a provider ignoring its signal", async () => {
  let signal;
  const complete = (_ctx, opts) => {
    signal = opts.signal;
    return new Promise(() => {});
  };
  const timed = await translateOutput("English", {
    config: { ...DEFAULTS, outputEnabled: true, timeoutMs: 10 },
    complete,
  });
  assert.equal(timed.status, "failed");
  assert.match(timed.error, /timed out/);
  assert.equal(signal.aborted, true);
  const controller = new AbortController();
  const pending = translateOutput("English", {
    config: { ...DEFAULTS, outputEnabled: true },
    signal: controller.signal,
    complete,
  });
  controller.abort();
  assert.equal((await pending).status, "cancelled");
});

test("Pi owned output cancellation discards a provider's late result and leaves later translations usable", async () => {
  const h = harness();
  h.ctx.mode = "tui"; // Ctrl+Alt+C is the TUI's.
  const started = Promise.withResolvers(),
    response = Promise.withResolvers();
  let signal;
  h.ctx.modelRegistry.streamSimple = (_model, _context, options) => {
    signal = options.signal;
    started.resolve();
    return { result: () => response.promise };
  };
  const pending = h.handle(h.event, h.ctx);
  await started.promise;
  assert.match(h.statuses.at(-1)[1], /Ctrl\+Alt\+C/);
  assert.equal(h.handle.cancel(), 1);
  assert.equal(signal.aborted, true);
  await pending;
  assert.equal(h.entries.length, 1);
  assert.equal(h.entries[0].data.status, "cancelled");
  assert.deepEqual(h.event.message, answer);
  response.resolve({ stopReason: "stop", content: [{ type: "text", text: "迟到的译文。" }] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.entries.length, 1, "A signal-ignoring provider cannot save a late success");
  await h.handle({ ...h.event, messageEntryId: "next-answer" }, h.ctx);
  assert.equal(h.entries.at(-1).data.status, "translated");
  assert.equal(h.handle.cancel(), 0);
  assert.deepEqual(h.statuses.at(-1), ["output-translation", undefined]);
});

for (const boundary of ["getters", "identity", "id", "tree", "dispose"]) {
  test(`Pi output ${boundary} invalidation blocks every late write, notification and status clear`, async () => {
    const h = harness();
    const started = Promise.withResolvers(),
      response = Promise.withResolvers();
    let signal;
    h.ctx.modelRegistry.streamSimple = (_model, _context, options) => {
      signal = options.signal;
      started.resolve();
      return { result: () => response.promise };
    };
    const pending = h.handle(h.event, h.ctx);
    await started.promise;
    const statuses = h.statuses.length;
    if (boundary === "getters") {
      for (const key of ["sessionManager", "hasUI", "ui", "mode"]) {
        Object.defineProperty(h.ctx, key, {
          get() {
            throw new Error("Invalidated");
          },
        });
      }
    } else if (boundary === "identity") h.ctx.sessionManager = { ...h.ctx.sessionManager };
    else if (boundary === "id") h.ctx.sessionManager.getSessionId = () => "replacement";
    else if (boundary === "tree") h.handle.invalidate();
    else {
      h.handle.dispose();
      h.handle.dispose();
    }
    if (["tree", "dispose"].includes(boundary)) assert.equal(signal.aborted, true);
    response.resolve({ stopReason: "stop", content: [{ type: "text", text: "迟到的译文。" }] });
    await assert.doesNotReject(pending);
    if (["tree", "dispose"].includes(boundary)) {
      // Pi's own navigation or reload stopped it: its card says so, once, and nothing comes late.
      assert.deepEqual(
        h.entries.map((e) => [e.data.status, /stopped by/.test(e.data.error)]),
        [["cancelled", true]],
      );
      assert.equal(h.notices.length, 1);
    } else {
      assert.deepEqual(h.entries, []);
      assert.deepEqual(h.notices, []);
    }
    assert.equal(h.statuses.length, statuses);
    assert.deepEqual(h.event.message, answer);
  });
}

for (const mode of ["tui", "rpc"])
  test(`${mode}: Pi waits for output only until interruption or queued input; the completed answer's card follows`, async () => {
    for (const release of ["interrupt", "queued", "already aborted"]) {
      const h = harness();
      const controller = new AbortController(),
        response = Promise.withResolvers();
      let queued = false,
        signal;
      Object.assign(h.ctx, { mode, signal: controller.signal, hasPendingMessages: () => queued });
      if (release === "already aborted") controller.abort();
      h.entries.push({ type: "message", id: "message-1" });
      h.ctx.modelRegistry.streamSimple = (_model, _context, options) => {
        signal = options.signal;
        return { result: () => response.promise };
      };
      let returned = false;
      const pending = h.handle(h.event, h.ctx).then(() => {
        returned = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 150));
      assert.equal(returned, release === "already aborted", "Only a prior interrupt releases the initial wait");
      if (release === "interrupt") controller.abort();
      else queued = true;
      await pending;
      assert.equal(signal.aborted, false, `${release}: the translation goes on`);
      h.entries.push({ type: "message", id: "message-2" }); // The next prompt's row.
      response.resolve({ stopReason: "stop", content: [{ type: "text", text: "公开回答译文。" }] });
      for (let i = 0; i < 20 && !h.entries.some((e) => e.type === "custom"); i++)
        await new Promise((resolve) => setImmediate(resolve));
      const card = h.entries.find((e) => e.type === "custom");
      assert.equal(card.data.status, "translated");
      assert.equal(card.data.answerStart, "Public final answer.", "A card after later rows names its answer");
    }
  });

for (const mode of ["print", "json"])
  test(`${mode}: ordinary abort cannot cancel completed output or release the one-shot process early`, async () => {
    const h = harness();
    const controller = new AbortController(),
      started = Promise.withResolvers(),
      response = Promise.withResolvers();
    let signal,
      returned = false;
    Object.assign(h.ctx, { mode, hasUI: false, signal: controller.signal });
    h.ctx.modelRegistry.streamSimple = (_model, _context, options) => {
      signal = options.signal;
      started.resolve();
      return { result: () => response.promise };
    };
    const write = process.stderr.write;
    process.stderr.write = () => true;
    try {
      const pending = h.handle(h.event, h.ctx).then(() => {
        returned = true;
      });
      await started.promise;
      controller.abort();
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(signal.aborted, false);
      assert.equal(returned, false, "Print/JSON must not exit with completed output still pending");
      response.resolve({ stopReason: "stop", content: [{ type: "text", text: "完成的译文。" }] });
      await pending;
    } finally {
      response.resolve({ stopReason: "stop", content: [] });
      process.stderr.write = write;
    }
    assert.equal(h.entries.at(-1).data.status, "translated");
    assert.deepEqual(h.event.message, answer);
  });

test("a configuration Pi cannot read warns once and adds no card to any answer", async () => {
  const h = harness();
  const handle = createOutputHandler(h.pi, {
    getConfig: () => {
      throw new Error("bad config");
    },
  });
  await handle(h.event, h.ctx);
  await handle({ ...h.event, messageEntryId: "message-2" }, h.ctx);
  assert.deepEqual(h.entries, []);
  assert.equal(h.notices.length, 1);
  assert.match(h.notices[0][0], /bad config/);
});

test("a reply Pi's provider reports as a refusal is asked once of the newest model of another family from that provider", async () => {
  const h = harness();
  h.ctx.model = { provider: "host", id: "claude-opus-5-5" };
  h.ctx.modelRegistry.getAvailable = () => [
    { provider: "host", id: "claude-sonnet-4-5" },
    { provider: "host", id: "claude-sonnet-4-6" },
    { provider: "other", id: "claude-sonnet-9" },
    { provider: "host", id: "claude-haiku-4-5" },
  ];
  const replies = [
    { stopReason: "error", rawStopReason: "refusal", content: [] },
    { stopReason: "stop", content: [{ type: "text", text: "公开回答译文。" }] },
  ];
  h.ctx.modelRegistry.streamSimple = (model, context, options) => {
    h.calls.push({ model, context, options });
    const reply = replies.shift();
    return { result: async () => reply };
  };
  await h.handle(h.event, h.ctx);
  assert.deepEqual(
    h.calls.map((call) => call.model.id),
    ["claude-opus-5-5", "claude-sonnet-4-6"],
  );
  assert.equal(h.calls[1].context.messages[0].content[0].text, h.calls[0].context.messages[0].content[0].text);
  assert.equal(h.entries[0].data.status, "translated");
  assert.equal(h.entries[0].data.model, "host/claude-sonnet-4-6");
  assert.equal(h.entries[0].data.fallbackFrom, "host/claude-opus-5-5");

  // Only a refusal falls back, and only once; with no other family it says why.
  const lone = harness();
  lone.ctx.model = { provider: "host", id: "claude-opus-5-5" };
  lone.ctx.modelRegistry.getAvailable = () => [{ provider: "host", id: "claude-opus-5-5" }];
  lone.ctx.modelRegistry.streamSimple = () => ({
    result: async () => ({ stopReason: "error", rawStopReason: "refusal", content: [] }),
  });
  await lone.handle(lone.event, lone.ctx);
  assert.match(lone.entries[0].data.error, /no sonnet model of host is available/);
});

test("completed main and subagent output are not suppressed by an inferred nested-run flag", async () => {
  const h = harness();
  h.handle.nested = () => true; // A legacy parent marker is not proof of display ownership.
  await h.handle(h.event, h.ctx);
  await h.handle.subagent(answer, { toolCallId: "nested-tool", mode: "single", index: 0, agent: "worker" }, h.ctx);
  assert.equal(h.calls.length, 2);
  assert.equal(h.entries.length, 2);
  assert.ok(h.entries.every((entry) => entry.data.status === "translated"));
});

test("a long answer whose parts fell back in part names the fallback model, whichever part finished last", async () => {
  const h = harness();
  h.ctx.model = { provider: "host", id: "claude-opus-5-5" };
  h.ctx.modelRegistry.getAvailable = () => [{ provider: "host", id: "claude-sonnet-4-6" }];
  const long = Array.from(
    { length: 5 },
    (_, i) => `Paragraph ${i + 1}.` + " The reason and the result.".repeat(60),
  ).join("\n\n");
  let refused = false;
  h.ctx.modelRegistry.streamSimple = (model, context) => ({
    result: async () => {
      // The first part is refused at once; the others answer later, after its fallback.
      if (!refused && model.id === "claude-opus-5-5") {
        refused = true;
        return { stopReason: "error", rawStopReason: "refusal", content: [] };
      }
      await new Promise((resolve) => setTimeout(resolve, model.id === "claude-opus-5-5" ? 20 : 0));
      return { stopReason: "stop", content: [{ type: "text", text: context.messages[0].content[0].text }] };
    },
  });
  await h.handle({ ...h.event, message: { ...answer, content: [{ type: "text", text: long }] } }, h.ctx);
  assert.equal(h.entries[0].data.status, "translated");
  assert.deepEqual(
    [h.entries[0].data.model, h.entries[0].data.fallbackFrom],
    ["host/claude-sonnet-4-6", "host/claude-opus-5-5"],
  );
});
