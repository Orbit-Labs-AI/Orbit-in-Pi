import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createTranslationCard } from "../pi/card.mjs";
import { createOutputHandler } from "../pi/output.mjs";
import { createSubagentHandler, subagentAnswers, subagentTasks, SUBAGENT_INPUT_ENTRY_TYPE } from "../pi/subagents.mjs";
import { DEFAULTS, LANGUAGE_INSTRUCTION } from "../shared/core.mjs";
import { modelCalls } from "./fixtures/model-calls.mjs";
import { EXAMPLE_PARAMETERS, exampleTools } from "./fixtures/pi-example.mjs";

const answer = (text = "Public child answer.", extra = {}) => ({
  role: "assistant",
  stopReason: "stop",
  content: [
    { type: "thinking", thinking: "PRIVATE synthetic reasoning" },
    { type: "text", text },
  ],
  ...extra,
});
const result = (agent = "worker", text, extra = {}) => ({
  agent,
  task: "A delegated task.",
  exitCode: 0,
  stopReason: "stop",
  messages: [{ role: "user", content: [{ type: "text", text: "PRIVATE synthetic prompt" }] }, answer(text)],
  ...extra,
});
const toolEnd = (mode = "single", results = [result()], id = "call-1") => ({
  toolName: "subagent",
  toolCallId: id,
  isError: false,
  result: {
    content: [
      { type: "text", text: "ORIGINAL MODEL-VISIBLE RESULT" },
      { type: "image", mimeType: "image/png", data: "synthetic-image" },
    ],
    structuredContent: { original: true },
    usage: { output: 3 },
    details: { mode, results },
  },
});
const call = (input = { agent: "worker", task: "请检查代码。" }, toolCallId = "call-1") => ({
  toolName: "subagent",
  toolCallId,
  input,
});
const freeze = (value) => {
  if (value && typeof value === "object") {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value;
};
const textOf = (context) => context.messages[0].content[0].text;
const config = {
  ...DEFAULTS,
  enabled: true,
  cacheEnabled: false,
  appendLanguageInstruction: false,
  outputEnabled: true,
};

function fixture(overrides = {}) {
  const entries = [],
    requests = [],
    notices = [],
    statuses = [];
  const f = { config: { ...config, ...overrides }, sessionId: "test", getConfigCalls: 0 };
  const ctx = {
    mode: "tui",
    hasUI: true,
    model: { provider: "fixture", id: "main", reasoning: false },
    sessionManager: {
      getSessionId: () => f.sessionId,
      getSessionFile: () => undefined,
      getLeafId: () => null,
      getBranch: () => entries,
    },
    ui: { notify: (...args) => notices.push(args), setStatus: (...args) => statuses.push(args) },
    modelRegistry: {
      streamSimple: (model, context, options) => {
        const request = { model, context, options };
        requests.push(request);
        return {
          result: async () => ({ stopReason: "stop", content: [{ type: "text", text: await f.translate(request) }] }),
        };
      },
    },
  };
  f.translate = async ({ context }) =>
    context.systemPrompt.includes("response translator")
      ? "公开子任务回答译文。"
      : textOf(context).replaceAll("请检查", "Please check").replaceAll("代码。", "the code.");
  const pi = {
    getAllTools: exampleTools,
    appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
  };
  const controls = {
    getConfig: () => {
      f.getConfigCalls++;
      return f.config;
    },
  };
  const shared = { ...controls, calls: modelCalls(pi) };
  const output = createOutputHandler(pi, shared),
    handler = createSubagentHandler(pi, output, shared);
  return Object.assign(f, { ctx, pi, handler, output, requests, entries, notices, statuses });
}

test("tools with the same task names but a different schema keep both task and report out of Translator", async () => {
  for (const shape of ["missing option", "different item", "different type"]) {
    const f = fixture();
    const parameters = structuredClone(EXAMPLE_PARAMETERS);
    if (shape === "missing option") delete parameters.properties.confirmProjectAgents;
    if (shape === "different item") parameters.properties.tasks.items.properties.model = { type: "string" };
    if (shape === "different type") parameters.properties.chain = { type: "string" };
    f.pi.getAllTools = () => [{ name: "subagent", parameters }];
    const task = call();
    await f.handler.toolCall(task, f.ctx);
    await f.handler.toolEnd(toolEnd(), f.ctx);
    assert.deepEqual(task, call(), shape);
    assert.equal(f.requests.length, 0, shape);
    assert.deepEqual(f.entries, [], shape);
  }
});

for (const mode of ["single", "parallel", "chain"])
  test(`subagent ${mode}: translates every task atomically, preserving all routing fields`, async () => {
    const f = fixture({ appendLanguageInstruction: true });
    const task = { agent: "中文-agent", task: "请检查 报告.md 和 `精确字面量`。", cwd: "/tmp/中文" };
    const input =
      mode === "single"
        ? { ...task }
        : { [mode === "parallel" ? "tasks" : "chain"]: [task, { ...task, agent: "second", task: "Already English." }] };
    Object.assign(input, { agentScope: "both", confirmProjectAgents: true });
    const event = call(input),
      before = structuredClone(input);
    assert.equal(await f.handler.toolCall(event, f.ctx), undefined);
    const tasks = subagentTasks(event.input).tasks;
    assert.equal(tasks[0].task, task.task.replace("请检查", "Please check") + "\n\n" + LANGUAGE_INSTRUCTION);
    if (mode !== "single") assert.equal(tasks[1].task, "Already English.");
    assert.equal(tasks[0].agent, task.agent);
    assert.equal(tasks[0].cwd, task.cwd);
    assert.equal(input.agentScope, before.agentScope);
    assert.equal(input.confirmProjectAgents, before.confirmProjectAgents);
    assert.equal(
      f.requests.length,
      mode === "single" ? 1 : 2,
      "English tasks get one Chinese preview, not an English rewrite",
    );
    assert.ok(!JSON.stringify(f.requests).includes("报告.md"));
    assert.ok(!JSON.stringify(f.requests).includes("精确字面量"));
    assert.equal(f.requests[0].context.tools, undefined);
    assert.equal(f.requests[0].context.messages.length, 1);
    assert.equal(f.requests[0].options.maxRetries, 0);
    assert.equal(f.entries[0].customType, SUBAGENT_INPUT_ENTRY_TYPE);
    assert.equal(f.entries[0].data.original, task.task);
    assert.deepEqual(f.entries[0].data.subagent, { toolCallId: "call-1", mode, index: 0, agent: task.agent });
  });

for (const task of ["{previous}", " {previous}\n{previous} "])
  test(`unanchored chain ${JSON.stringify(task)} blocks before dispatch instead of claiming unrelated children`, async () => {
    const f = fixture();
    const event = freeze(call({ chain: [{ agent: "worker", task }] }));
    const result = await f.handler.toolCall(event, f.ctx);
    assert.equal(result.block, true);
    assert.match(result.reason, /fixed non-whitespace task text/);
    assert.equal(f.requests.length, 0);
    assert.deepEqual(f.entries, []);
    assert.equal(event.input.chain[0].task, task);
  });

test("Input off preserves a placeholder-only chain without publishing a wildcard ownership ticket", async (t) => {
  const key = "TRANSLATOR_PI_HANDOFF",
    old = process.env[key];
  t.after(() => {
    if (old === undefined) delete process.env[key];
    else process.env[key] = old;
  });
  const f = fixture({ enabled: false });
  const event = freeze(call({ chain: [{ agent: "worker", task: "{previous}" }] }));
  assert.equal(await f.handler.toolCall(event, f.ctx), undefined);
  assert.equal(f.requests.length, 0);
  assert.equal(process.env[key], undefined);
});

test("chain operators are masked even in prose, restored exactly, and cached by the original task", async () => {
  const f = fixture({ cacheEnabled: true });
  const task = "请检查 {previous} 然后再次检查 {previous}，以及 `{previous}`。";
  let sequence = 0;
  const event = () => call({ chain: [{ agent: "a", task }] }, `cache-${sequence++}`);
  const one = event();
  assert.equal(await f.handler.toolCall(one, f.ctx), undefined);
  assert.equal(one.input.chain[0].task, task.replace("请检查", "Please check"));
  assert.ok(!textOf(f.requests[0].context).includes("{previous}"));
  const two = event();
  assert.equal(await f.handler.toolCall(two, f.ctx), undefined);
  assert.equal(f.requests.length, 1);
  assert.equal(f.entries.at(-1).data.reused, true);
  assert.equal(f.entries.at(-1).data.original, task);
});

for (const kind of ["omit", "duplicate", "new operator", "stale cache"])
  test(`chain ${kind} cannot damage {previous} or dispatch original tasks`, async () => {
    const f = fixture({ cacheEnabled: kind === "stale cache" });
    const event = call({ chain: [{ agent: "a", task: "请检查 {previous}。" }] });
    const before = structuredClone(event);
    if (kind === "stale cache")
      f.entries.push({
        type: "custom",
        customType: "prompt-translation",
        data: {
          status: "translated",
          original: event.input.chain[0].task,
          translated: "Bad cached task without its operator.",
        },
      });
    f.translate = async ({ context }) => {
      const text = textOf(context).replace("请检查", "Please check"),
        token = text.match(/__PT_[a-f0-9]{8}_\d+__/u)[0];
      if (kind === "duplicate") return text + token;
      if (kind === "new operator") return text + "{previous}";
      return text.replace(token, "");
    };
    const blocked = await f.handler.toolCall(event, f.ctx);
    assert.equal(blocked.block, true);
    assert.match(blocked.reason, /NOT dispatched/);
    assert.deepEqual(event, before);
    assert.equal(f.requests.length, 1, "No repair, and malformed cached operators must not be reused");
  });

for (const failure of ["provider", "incomplete", "empty", "config", "journal", "entry", "status", "frozen args"])
  test(`subagent input ${failure} failure is fail-closed and leaves the whole batch unchanged`, async (t) => {
    const f = fixture();
    const event = call({
      tasks: [
        { agent: "one", task: "请检查第一项。" },
        { agent: "two", task: "请检查第二项。" },
      ],
    });
    const before = structuredClone(event);
    if (failure === "config")
      Object.defineProperty(f, "config", {
        get: () => {
          throw new Error("bad config");
        },
      });
    else if (failure === "journal") {
      const dir = mkdtempSync(join(tmpdir(), "subagent-unit-"));
      t.after(() => rmSync(dir, { recursive: true, force: true }));
      f.ctx.sessionManager.getSessionFile = () => join(dir, "missing", "..", "not-a-directory", "session.jsonl");
      // A non-directory parent makes the write-ahead append fail before any call.
      const { writeFileSync } = await import("node:fs");
      writeFileSync(join(dir, "not-a-directory"), "fixture");
    } else if (failure === "entry")
      f.pi.appendEntry = () => {
        throw new Error("storage unavailable");
      };
    else if (failure === "status")
      f.ctx.ui.setStatus = () => {
        throw new Error("removed UI");
      };
    else if (failure === "frozen args") Object.freeze(event.input);
    else if (failure === "provider")
      f.translate = async ({ context }) => {
        if (textOf(context).includes("第二")) throw new Error("provider unavailable");
        return "First task.";
      };
    else
      f.ctx.modelRegistry.streamSimple = () => ({
        result: async () => ({ stopReason: failure === "incomplete" ? "length" : "stop", content: [] }),
      });
    const blocked = await f.handler.toolCall(event, f.ctx);
    assert.equal(blocked.block, true);
    assert.deepEqual(event, before);
  });

test("English tasks retain exact submitted bytes and get a Chinese card under Input even with Output off", async () => {
  const f = fixture({ outputEnabled: false, appendLanguageInstruction: true });
  const original = "Read ./src/组件Panel.vue and do not edit files.";
  f.translate = async ({ context }) =>
    textOf(context).replace("Read ", "阅读 ").replace(" and do not edit files.", "，不要修改文件。");
  const event = call({ agent: "worker", task: original }),
    before = structuredClone(event);
  assert.equal(await f.handler.toolCall(event, f.ctx), undefined);
  assert.deepEqual(event, before, "Not even a language instruction is appended to an English task");
  assert.equal(f.requests.length, 1);
  assert.ok(f.requests[0].context.systemPrompt.includes("response translator"));
  assert.deepEqual([f.entries[0].data.original, f.entries[0].data.submitted], [original, original]);
  assert.equal(f.entries[0].data.displayText, "阅读 ./src/组件Panel.vue，不要修改文件。");
  await f.handler.toolCall(event, f.ctx);
  assert.equal(f.requests.length, 1, "Duplicate task events cannot duplicate a Chinese preview");
  assert.equal(f.entries.length, 1);
  f.config.enabled = false;
  await f.handler.toolCall(call({ agent: "worker", task: "Another English task." }, "input-off"), f.ctx);
  assert.equal(f.requests.length, 1);
});

test("mixed-language task preview preserves Chinese sections and never replaces the English submitted task", async () => {
  const f = fixture({ outputEnabled: false });
  const original = "请检查代码。\nDo not edit files.";
  f.translate = async ({ context }) =>
    context.systemPrompt.includes("response translator")
      ? textOf(context).replace("Do not edit files.", "不要修改文件。")
      : textOf(context).replace("请检查代码。", "Please check the code.");
  const event = call({ agent: "worker", task: original });
  assert.equal(await f.handler.toolCall(event, f.ctx), undefined);
  assert.equal(event.input.task, "Please check the code.\nDo not edit files.");
  assert.equal(f.entries.at(-1).data.displayText, "请检查代码。\n不要修改文件。");
  assert.equal(f.entries.at(-1).data.original, original);
  assert.equal(f.requests.length, 2);
});

for (const cancelled of [false, true])
  test(`English preview failure retains the English; cancellation prevents dispatch (cancelled=${cancelled})`, async () => {
    const f = fixture(),
      started = Promise.withResolvers(),
      release = Promise.withResolvers();
    f.translate = async () => {
      started.resolve();
      await release.promise;
      throw new Error("fixture display unavailable");
    };
    const event = call({ agent: "worker", task: "Inspect the report." }),
      before = structuredClone(event);
    const pending = f.handler.toolCall(event, f.ctx);
    await started.promise;
    if (cancelled) f.handler.cancel();
    release.resolve();
    const result = await pending;
    assert.deepEqual(event, before);
    if (cancelled) assert.equal(result.block, true);
    else {
      assert.equal(result, undefined);
      assert.match(f.entries.at(-1).data.displayError, /English task retained/);
    }
  });

test("literal-only tasks, unrelated tools and calls the tool itself refuses skip before config", async () => {
  const f = fixture();
  for (const event of [
    call({ tasks: [{ agent: "a", task: "报告.md" }] }),
    { toolName: "other", input: { task: "请检查" } },
  ]) {
    assert.equal(await f.handler.toolCall(event, f.ctx), undefined);
  }
  for (const input of [
    { prompt: "请检查" },
    { agent: "a", task: "请检查", async: true },
    { tasks: [] },
    { agent: "a", task: "请检查", chain: [{ agent: "b", task: "请检查" }] },
    { tasks: [{ agent: "a", task: 42 }] },
    { tasks: Array(2) },
    { tasks: Array.from({ length: 9 }, () => ({ agent: "a", task: "请检查" })) },
  ]) {
    assert.equal(subagentTasks(input), undefined);
    assert.equal(await f.handler.toolCall(freeze(call(input)), f.ctx), undefined);
  }
  assert.equal(f.getConfigCalls, 0);
  f.config.enabled = false;
  assert.equal(await f.handler.toolCall(call(), f.ctx), undefined, "Input off permits the original task");
  assert.equal(f.requests.length, 0);
});

for (const boundary of ["cancel", "abort", "invalidate", "dispose", "session", "stale context"])
  test(`subagent ${boundary} during the first input prevents ALL dispatch and late records`, async () => {
    const f = fixture();
    const started = Promise.withResolvers(),
      release = Promise.withResolvers(),
      abort = new AbortController();
    f.ctx.signal = abort.signal;
    f.translate = async () => {
      started.resolve();
      await release.promise;
      return "Translated task.";
    };
    const event = call({
        chain: [
          { agent: "a", task: "请检查第一项。" },
          { agent: "b", task: "请检查第二项。" },
        ],
      }),
      before = structuredClone(event);
    const pending = f.handler.toolCall(event, f.ctx);
    await started.promise;
    if (boundary === "abort") abort.abort();
    else if (boundary === "session") f.sessionId = "replacement";
    else if (boundary === "stale context")
      Object.defineProperty(f.ctx, "sessionManager", {
        get: () => {
          throw new Error("disposed context");
        },
      });
    else f.handler[boundary]();
    release.resolve();
    assert.equal((await pending).block, true);
    assert.deepEqual(event, before);
    assert.equal(f.requests.length, 1);
    if (!["cancel", "abort"].includes(boundary)) assert.equal(f.entries.length, 0);
    else {
      assert.equal(f.entries[0].data.status, "cancelled");
      f.ctx.signal = undefined;
      assert.equal(await f.handler.toolCall(call(), f.ctx), undefined, "Cancellation does not disable the next input");
    }
  });

for (const mode of ["single", "parallel", "chain"])
  test(`${mode} results translate full public final text only, and never modify ANY tool result field`, async () => {
    const f = fixture();
    const results = mode === "single" ? [result()] : [result("same"), result("same", "Second final answer.")];
    results[0].messages.at(-1).content.push({ type: "text", text: "Another visible text block." });
    const event = freeze(toolEnd(mode, results)),
      before = structuredClone(event);
    assert.equal(await f.handler.toolEnd(event, f.ctx), undefined);
    assert.deepEqual(event, before);
    assert.equal(f.entries.length, results.length);
    assert.equal(f.requests.length, results.length);
    assert.ok(!JSON.stringify(f.requests).includes("PRIVATE"));
    assert.match(f.entries[0].data.original, /Another visible text block/);
    assert.ok(f.entries.every((entry) => entry.customType === "output-translation" && entry.data.subagent));
    assert.equal(f.entries.at(-1).data.subagent.index, results.length - 1);
    assert.ok(
      f.entries.every((entry) => entry.data.messageEntryId === undefined),
      "Do not fabricate persisted message IDs",
    );
    await f.handler.toolEnd(event, f.ctx);
    assert.equal(f.requests.length, results.length, "Duplicate completion events cannot duplicate cards");
    f.entries.length = 0;
    await f.handler.toolEnd(event, f.ctx);
    assert.equal(f.requests.length, results.length * 2, "Dedupe follows the active branch, not an abandoned one");
  });

test("partial/error/aborted/unsupported outputs never leak reasoning, stderr, or arbitrary tool content", async () => {
  const f = fixture();
  const skipped = [
    result("a", "unfinished", { exitCode: -1 }),
    result("b", "failed", { exitCode: 1 }),
    result("c", "aborted", { stopReason: "aborted" }),
    result("d", "no reason", { messages: [answer("partial", { stopReason: undefined })] }),
    result("e", "tool", {
      messages: [
        answer("not final", {
          content: [
            { type: "text", text: "Working" },
            { type: "toolCall", name: "read" },
          ],
        }),
      ],
    }),
  ];
  assert.deepEqual(subagentAnswers({ mode: "parallel", results: skipped }), []);
  const event = toolEnd("parallel", [result("success"), ...skipped]);
  event.isError = true;
  await f.handler.toolEnd(event, f.ctx);
  assert.equal(f.requests.length, 1, "A failed batch retains successful siblings' display translations");
  for (const details of [undefined, { output: "English" }, { mode: "custom", results: [result()] }]) {
    await f.handler.toolEnd(
      { ...toolEnd(), result: { content: [{ type: "text", text: "Do not translate this unknown result." }], details } },
      f.ctx,
    );
  }
  assert.equal(f.requests.length, 1);
});

test("concurrent duplicate outputs share one claim; separate call IDs, even with identical answers, remain distinct", async () => {
  const f = fixture(),
    started = Promise.withResolvers(),
    release = Promise.withResolvers();
  f.translate = async () => {
    started.resolve();
    await release.promise;
    return "译文";
  };
  const event = toolEnd();
  const pending = f.handler.toolEnd(event, f.ctx);
  await started.promise;
  await f.handler.toolEnd(event, f.ctx);
  release.resolve();
  await pending;
  assert.equal(f.requests.length, 1);
  await f.handler.toolEnd(toolEnd("single", [result()], "call-2"), f.ctx);
  assert.equal(f.requests.length, 2);
});

for (const boundary of ["cancel", "invalidate", "dispose", "session"])
  test(`subagent output ${boundary} stops the batch without changing its result`, async () => {
    const f = fixture(),
      started = Promise.withResolvers(),
      release = Promise.withResolvers();
    f.translate = async () => {
      started.resolve();
      await release.promise;
      return "不得晚到的译文";
    };
    const event = freeze(toolEnd("parallel", [result("a"), result("b")])),
      before = structuredClone(event);
    const pending = f.handler.toolEnd(event, f.ctx);
    await started.promise;
    if (boundary === "session") f.sessionId = "new";
    else {
      f.output[boundary]();
      f.handler[boundary]();
    }
    const count = f.entries.length;
    release.resolve();
    await pending;
    assert.deepEqual(event, before);
    assert.equal(f.requests.length, 1);
    assert.ok(!f.entries.some((entry) => entry.data.translated));
    if (boundary !== "cancel") assert.equal(f.entries.length, count);
  });

test("TUI release keeps a subagent batch serial in the background; cancellation stops remaining answers", async () => {
  const f = fixture(),
    started = Promise.withResolvers(),
    release = Promise.withResolvers(),
    abort = new AbortController();
  f.ctx.signal = abort.signal;
  f.translate = async () => {
    started.resolve();
    await release.promise;
    return "显示译文。";
  };
  const pending = f.handler.toolEnd(toolEnd("parallel", [result("a"), result("b"), result("c")]), f.ctx);
  await started.promise;
  abort.abort();
  await pending;
  assert.equal(f.requests.length, 1, "Releasing Pi's wait must not fan out every remaining answer");
  assert.equal(f.entries.length, 0, "An ordinary TUI abort leaves display translation running");
  f.handler.cancel();
  f.output.cancel();
  release.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.requests.length, 1);
  assert.deepEqual(
    f.entries.map((entry) => entry.data.status),
    ["cancelled"],
  );
});

for (const mode of ["tui", "rpc", "json", "print"])
  test(`${mode} abort retains the entire completed subagent display batch`, async () => {
    const f = fixture(),
      started = Promise.withResolvers(),
      release = Promise.withResolvers(),
      abort = new AbortController();
    f.ctx.mode = mode;
    f.ctx.hasUI = ["tui", "rpc"].includes(mode);
    f.ctx.signal = abort.signal;
    f.translate = async () => {
      started.resolve();
      await release.promise;
      return "显示译文。";
    };
    const pending = f.handler.toolEnd(toolEnd("parallel", [result("a"), result("b")]), f.ctx);
    await started.promise;
    abort.abort();
    if (f.ctx.hasUI) {
      await pending;
      assert.equal(f.entries.length, 0, "The parent can settle before display is ready");
      assert.equal(f.requests[0].options.signal.aborted, false);
    }
    release.resolve();
    await pending;
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(f.requests.length, 2);
    assert.deepEqual(
      f.entries.map((entry) => entry.data.status),
      ["translated", "translated"],
    );
  });

test("a subagent output translation failure keeps original results and permits the next successful sibling", async () => {
  const f = fixture();
  f.translate = async () => {
    if (f.requests.length === 1) throw new Error("offline");
    return "第二个回答。";
  };
  const event = freeze(toolEnd("parallel", [result("a"), result("b")]));
  assert.equal(await f.handler.toolEnd(event, f.ctx), undefined);
  assert.deepEqual(
    f.entries.map((entry) => entry.data.status),
    ["failed", "translated"],
  );
  assert.equal(f.requests.length, 2);
  assert.equal(event.result.content[0].text, "ORIGINAL MODEL-VISIBLE RESULT");
});

test("subagent cards distinguish same-name agents by mode, index and call ID, sanitizing controls", () => {
  class Component {
    constructor(text) {
      this.text = typeof text === "string" ? text : "";
      this.children = [];
    }
    addChild(child) {
      this.children.push(child);
    }
  }
  const data = {
    direction: "output",
    original: "Original answer.",
    translated: "译文。",
    subagent: { mode: "parallel", index: 1, agent: "worker\x1b[31m", toolCallId: "call-2" },
  };
  const card = createTranslationCard(
    data,
    { output: true },
    { fg: (_color, text) => text, bg: (_color, text) => text },
    { Box: Component, Text: Component, Spacer: Component, Markdown: Component },
  );
  const rendered = card.children.map((child) => child.text).join("\n");
  assert.match(rendered, /Subagent parallel #2 · worker/);
  assert.match(rendered, /call-2/);
  assert.match(rendered, /display only/);
  assert.match(rendered, /译文/);
  assert.ok(!rendered.includes("\x1b"));
  assert.ok(!rendered.includes(data.original));
});

test("entry opts out before registration and reads its entire subagent graph through reloadable require", () => {
  const source = readFileSync(new URL("../pi/index.ts", import.meta.url), "utf8");
  assert.match(source, /require\("\.\/subagents\.mjs"\)/);
  assert.ok(source.indexOf('TRANSLATOR_PI_BYPASS === "1"') < source.indexOf("pi.registerEntryRenderer"));
  assert.match(source, /pi\.on\("tool_call", subagents\.toolCall\)/);
  assert.match(source, /pi\.on\("tool_execution_end", subagents\.toolEnd\)/);
  assert.ok(!source.includes('pi.on("tool_result"'));
});
