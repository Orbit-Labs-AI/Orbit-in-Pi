import assert from "node:assert/strict";
import test from "node:test";
import { createInputHandler } from "../pi/input.mjs";
import { createOutputHandler } from "../pi/output.mjs";
import { createSubagentHandler } from "../pi/subagents.mjs";
import { usageSummary } from "../pi/usage.mjs";
import { DEFAULTS } from "../shared/core.mjs";
import { modelCalls } from "./fixtures/model-calls.mjs";
import { exampleTools } from "./fixtures/pi-example.mjs";

const usage = (n = 1) => ({
  input: n,
  output: 2 * n,
  cacheRead: 3 * n,
  cacheWrite: 4 * n,
  totalTokens: 10 * n,
  reasoning: n,
  cost: { input: n / 100, output: n / 50, cacheRead: n / 1000, cacheWrite: n / 100, total: n * 0.041 },
});
const FREE = { ...usage(0), cost: usage(0).cost };
const reply = (text = "Translated.", extra = {}) => ({
  provider: "fixture",
  model: "claude-opus-5",
  stopReason: "stop",
  content: [{ type: "text", text }],
  usage: usage(),
  ...extra,
});
const tick = () => new Promise((resolve) => setImmediate(resolve));
const until = async (predicate) => {
  for (let n = 0; !predicate(); n++) {
    assert.ok(n < 1000, "fixture did not reach boundary");
    await tick();
  }
};
const event = (text = "请检查代码。") => ({ text, source: "interactive" });
const answer = (text = "A complete public answer.", id = "answer") => ({
  outcome: "completed",
  messageEntryId: id,
  message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text }] },
});

function fixture(config = {}, retry) {
  const f = {
    entries: [],
    requests: [],
    config: { ...DEFAULTS, outputEnabled: true, cacheEnabled: false, ...config },
  };
  const model = { provider: "fixture", id: "claude-opus-5", api: "a", reasoning: false };
  f.ctx = {
    sessionManager: {
      getSessionId: () => "session",
      getSessionFile: () => undefined,
      getEntries: () => f.entries,
      getLeafId: () => null,
      getBranch: () => f.entries,
    },
    model,
    hasUI: true,
    mode: "rpc",
    isIdle: () => true,
    hasPendingMessages: () => false,
    ui: { notify() {}, setStatus() {}, setWidget() {} },
    modelRegistry: {
      find: () => undefined,
      getAvailable: () => [model, { ...model, id: "claude-sonnet-5" }],
      streamSimple: (model, context, options) => {
        const request = { model, context, options, index: f.requests.length };
        f.requests.push(request);
        return { result: () => f.respond(request) };
      },
    },
  };
  f.respond = async ({ context, model, index }) =>
    reply(context.messages[0].content[0].text.replaceAll("请检查代码。", "Check the code."), {
      model: model.id,
      usage: usage(index + 1),
    });
  f.pi = {
    getAllTools: exampleTools,
    getCommands: () => [],
    appendEntry: (customType, data) => f.entries.push({ type: "custom", customType, data }),
    appendUsage: (record) => f.entries.push({ type: "usage", ...record }),
  };
  const options = { getConfig: () => f.config, calls: modelCalls(f.pi, retry) };
  f.input = createInputHandler(f.pi, options);
  f.output = createOutputHandler(f.pi, options);
  f.subagents = createSubagentHandler(f.pi, f.output, options);
  f.bills = () => f.entries.filter(({ type }) => type === "usage");
  return f;
}

for (const direction of ["input", "output"])
  test(`${direction} shows a busy provider's retry, then clears it after success`, async () => {
    const f = fixture({}, { enabled: true, baseDelayMs: 10 });
    f.ctx.mode = "tui";
    const shown = [];
    const status = (_key, value) => shown.push(Array.isArray(value) ? value.join("\n") : value);
    f.ctx.ui.setWidget = status;
    f.ctx.ui.setStatus = status;
    const respond = f.respond;
    f.respond = async (request) =>
      request.index
        ? direction === "input"
          ? respond(request)
          : reply("完整回答。")
        : reply("", { stopReason: "error", errorMessage: "HTTP 503" });
    if (direction === "input") assert.equal((await f.input(event(), f.ctx)).action, "transform");
    else await f.output(answer(), f.ctx);
    assert.equal(f.requests.length, 2);
    assert.match(shown.join("\n"), /Retry 1\/3 in 10 ms/);
    assert.equal(shown.at(-1), undefined);
    assert.equal(f.bills().length, 2);
  });

for (const [what, broken, attempts] of [
  ["an empty reply", { content: [] }, 2],
  ["a reply cut off", { stopReason: "length" }, 2],
  ["an overload", { stopReason: "error", errorMessage: "HTTP 503" }, 4],
  ["a lost literal", {}, 1],
])
  test(`${what} is on Pi's bill with every attempt, although the translation failed`, async () => {
    const f = fixture({}, { enabled: true });
    f.respond = async ({ index }) => reply("Lost the marker", { usage: usage(index + 1), ...broken });
    assert.equal((await f.input(event("请检查 `private-fixture.ts`"), f.ctx)).action, "handled");
    assert.deepEqual(
      f.bills(),
      Array.from({ length: attempts }, (_, i) => ({
        type: "usage",
        kind: "translator",
        provider: "fixture",
        model: "claude-opus-5",
        usage: usage(i + 1),
        note: "input",
      })),
    );
  });

test("each reply is billed to the model that gave it: another family after a refusal, or the one a router chose", async () => {
  const f = fixture();
  f.respond = async ({ model, index }) =>
    index
      ? reply("Check the code.", { model: model.id, responseModel: "claude-sonnet-5-1", usage: usage(2) })
      : reply("", { model: model.id, rawStopReason: "refusal", stopReason: "error" });
  assert.equal((await f.input(event(), f.ctx)).action, "transform");
  assert.deepEqual(
    f.bills().map(({ model, usage }) => [model, usage.totalTokens]),
    [
      ["claude-opus-5", 10],
      ["claude-sonnet-5-1", 20],
    ],
  );
});

test("a reply without sound usage puts nothing on the bill", async () => {
  const f = fixture();
  for (const reported of [
    undefined,
    null,
    {},
    FREE,
    { ...usage(), cost: undefined },
    { ...usage(), input: -1 },
    { ...usage(), output: "2" },
    { ...usage(), totalTokens: Infinity },
    { ...usage(), cost: { ...usage().cost, total: NaN } },
  ]) {
    f.respond = async () => reply("Check the code.", { usage: reported });
    assert.equal((await f.input(event(), f.ctx)).action, "transform");
  }
  f.respond = async () => {
    throw new Error("network fixture failure");
  };
  await f.input(event(), f.ctx);
  assert.deepEqual(f.bills(), []);
});

test("cache hits, texts that need no translation, switched-off directions and a missing model cost nothing", async () => {
  const f = fixture({ cacheEnabled: true });
  await f.input(event(), f.ctx);
  await f.input(event(), f.ctx);
  await f.input(event("English prompt."), f.ctx);
  await f.input(event("报告.md"), f.ctx);
  await f.output(answer("已经完成。"), f.ctx);
  Object.assign(f.config, { enabled: false, outputEnabled: false });
  await f.input(event("新的中文"), f.ctx);
  await f.output(answer(), f.ctx);
  Object.assign(f.config, { enabled: true, provider: "fixture", model: "missing" });
  await f.input(event("新的中文"), f.ctx);
  assert.deepEqual([f.requests.length, f.bills().length], [1, 1]);
});

test("the parts of a long answer are all billed, also those that arrive after another part failed", async () => {
  const f = fixture(),
    releases = [];
  f.respond = ({ index }) => new Promise((resolve) => (releases[index] = resolve));
  const pending = f.output(
    answer(Array.from({ length: 4 }, () => "A long fixture sentence. ".repeat(60)).join("\n\n")),
    f.ctx,
  );
  await until(() => releases.length === 4);
  releases[0](reply("First part.", { usage: usage(1) }));
  releases[1](reply("", { usage: usage(2), stopReason: "error" }));
  await pending;
  assert.ok(f.requests[2].options.signal.aborted);
  releases[2](reply("Late part.", { usage: usage(3) }));
  releases[3](reply("", { usage: usage(4), stopReason: "aborted" }));
  await until(() => f.bills().length === 4);
  assert.deepEqual(
    f.bills().map(({ note, usage }) => [note, usage.totalTokens]),
    [10, 20, 30, 40].map((tokens) => ["output", tokens]),
  );
});

for (const [what, timeoutMs, stop] of [
  ["the user cancelled", null, (f) => f.input.cancel()],
  ["ran out of time", 5, () => {}],
])
  test(`what a reply used is billed even when it comes after ${what}`, async () => {
    const f = fixture({ timeoutMs }),
      late = Promise.withResolvers();
    f.respond = () => late.promise;
    const pending = f.input(event(), f.ctx);
    await until(() => f.requests.length === 1);
    stop(f);
    assert.equal((await pending).action, "handled");
    assert.deepEqual(f.bills(), []);
    late.resolve(reply("Late text", { usage: usage(7) }));
    await until(() => f.bills().length === 1);
    assert.deepEqual(f.bills()[0].usage, usage(7));
  });

test("tasks, previews and reports of subagents are billed as such; the same call costs nothing twice", async (t) => {
  const f = fixture();
  t.after(() => f.subagents.dispose());
  f.respond = async ({ context, index }) =>
    reply(
      context.messages[0].content[0].text
        .replace("请检查代码。", "Check the code.")
        .replace("Do not edit files.", "不要修改文件。"),
      { usage: usage(index + 1) },
    );
  const call = {
    toolName: "subagent",
    toolCallId: "call",
    input: { agent: "worker", task: "请检查代码。\nDo not edit files." },
  };
  await f.subagents.toolCall(call, f.ctx);
  await f.subagents.toolCall(call, f.ctx);
  assert.equal(f.bills().length, 2);
  const messages = [answer().message];
  const results = [{ agent: "worker", task: "Public task", exitCode: 0, messages }];
  const end = { toolName: "subagent", toolCallId: "call", result: { details: { mode: "single", results } } };
  await f.subagents.toolEnd(end, f.ctx);
  await f.subagents.toolEnd(end, f.ctx);
  assert.deepEqual(
    f.bills().map(({ note }) => note),
    ["subagent", "subagent", "subagent"],
  );
});

test("eight parallel tasks are translated one after the other", async (t) => {
  const f = fixture();
  t.after(() => f.subagents.dispose());
  let running = 0;
  f.respond = async () => {
    assert.equal(++running, 1);
    await tick();
    running--;
    return reply("显示译文。");
  };
  const input = { tasks: Array.from({ length: 8 }, () => ({ agent: "w", task: "English task." })) };
  assert.equal(await f.subagents.toolCall({ toolName: "subagent", toolCallId: "eight", input }, f.ctx), undefined);
  assert.equal(f.requests.length, 8);
});

test("/translator usage adds up its own entries by direction and says what is missing", () => {
  const ctx = (...entries) => ({ sessionManager: { getEntries: () => entries } });
  const entry = (note, n, extra = {}) => ({ type: "usage", kind: "translator", note, usage: usage(n), ...extra });
  assert.match(usageSummary(ctx()), /No translation request has reported usage yet/);
  const summary = usageSummary(
    ctx(
      entry("input", 1000),
      entry("input", 500),
      entry("output", 1),
      entry("output", 1, { usage: { input: 5 } }),
      entry("input", 9, { kind: "cache_warm" }),
      { type: "message", message: { role: "assistant", usage: usage(9) } },
    ),
  );
  const lines = summary.split("\n");
  assert.equal(lines[1], "input: 2 requests · input 1,500 · output 3,000 · cache read 4,500, write 6,000 · $61.500000");
  assert.equal(lines[2], "output: 1 request · input 1 · output 2 · cache read 3, write 4 · $0.041000");
  assert.match(lines[3], /without reported usage is missing/);
  assert.equal(lines.length, 4);
});
