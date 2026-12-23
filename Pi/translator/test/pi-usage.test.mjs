import assert from "node:assert/strict";
import test from "node:test";
import { createControls } from "../pi/controls.mjs";
import { createInputHandler } from "../pi/input.mjs";
import { createOutputHandler } from "../pi/output.mjs";
import { createSubagentHandler, subagentTasks } from "../pi/subagents.mjs";
import { createUsageAccounting, numericUsage, usageReceipts, USAGE_ENTRY_TYPE } from "../pi/usage.mjs";
import { DEFAULTS } from "../shared/core.mjs";

const usage = (n = 1) => ({
  input: n,
  output: 2 * n,
  cacheRead: 3 * n,
  cacheWrite: 4 * n,
  totalTokens: 10 * n,
  reasoning: n,
  cacheWrite1h: n,
  cost: { input: n / 100, output: n / 50, cacheRead: n / 1000, cacheWrite: n / 100, total: n * 0.041 },
});
const reply = (text = "Translated.", extra = {}) => ({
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

function fixture(config = {}) {
  const f = {
    entries: [],
    branch: [],
    requests: [],
    notices: [],
    id: "session",
    config: { ...DEFAULTS, outputEnabled: true, cacheEnabled: false, ...config },
  };
  const manager = {
    getSessionId: () => f.id,
    getSessionFile: () => undefined,
    getEntries: () => f.entries,
    getLeafId: () => f.branch.at(-1)?.id ?? null,
    getBranch: () => f.branch,
  };
  const model = { provider: "fixture", id: "claude-opus-5", reasoning: false },
    other = { ...model, id: "claude-sonnet-5" };
  f.ctx = {
    sessionManager: manager,
    model,
    hasUI: true,
    mode: "rpc",
    isIdle: () => true,
    hasPendingMessages: () => false,
    ui: { notify: (...args) => f.notices.push(args), setStatus() {}, setWidget() {} },
    modelRegistry: {
      find: () => model,
      getAvailable: () => [model, other],
      streamSimple: (model, context, options) => {
        const request = { model, context, options, index: f.requests.length };
        f.requests.push(request);
        return { result: () => f.respond(request) };
      },
    },
  };
  f.respond = async ({ context, index }) =>
    reply(context.messages[0].content[0].text.replaceAll("请检查代码。", "Check the code."), {
      usage: usage(index + 1),
    });
  f.pi = {
    getCommands: () => [],
    appendEntry: (customType, data) => {
      const entry = {
        id: String(f.entries.length + 1),
        parentId: manager.getLeafId(),
        type: "custom",
        customType,
        data,
      };
      f.entries.push(entry);
      f.branch.push(entry);
    },
  };
  f.ledger = createUsageAccounting(f.pi);
  const options = { getConfig: () => f.config, usage: f.ledger };
  f.input = createInputHandler(f.pi, options);
  f.output = createOutputHandler(f.pi, options);
  f.subagents = createSubagentHandler(f.pi, f.output, options);
  f.receipts = () => usageReceipts(f.entries);
  f.complete = (signal) => f.ledger.complete(f.ctx, model, {}, { signal }, "input");
  return f;
}

for (const failure of ["empty", "length", "error", "refusal", "literal"])
  test(`per-attempt input usage survives ${failure} validation/fallback`, async () => {
    const f = fixture();
    f.respond = async ({ index }) =>
      reply("Lost protected marker", {
        usage: usage(index + 1),
        ...(failure === "empty"
          ? { content: [] }
          : failure === "length"
            ? { stopReason: "length" }
            : failure === "error"
              ? { stopReason: "error" }
              : failure === "refusal"
                ? { stopReason: "error", rawStopReason: "refusal" }
                : {}),
      });
    assert.equal((await f.input(event("请检查 `private-fixture.ts`"), f.ctx)).action, "handled");
    const rows = f.receipts(),
      attempts = failure === "literal" ? 1 : 2;
    assert.equal(f.requests.length, attempts);
    assert.equal(rows.length, attempts);
    assert.deepEqual(
      rows.map((r) => r.usage),
      Array.from({ length: attempts }, (_, i) => usage(i + 1)),
    );
    assert.equal(new Set(rows.map((r) => r.requestId)).size, attempts);
    assert.ok(rows.every((r) => r.direction === "input" && r.nativeAccounting === false));
    assert.equal(
      rows[0].status,
      failure === "refusal"
        ? "refused"
        : failure === "length"
          ? "incomplete"
          : failure === "error"
            ? "error"
            : "completed",
    );
    if (failure === "refusal")
      assert.deepEqual(
        rows.map((r) => r.model),
        ["claude-opus-5", "claude-sonnet-5"],
      );
    for (const row of rows)
      assert.deepEqual(
        Object.keys(row).sort(),
        ["version", "requestId", "provider", "model", "usage", "status", "direction", "nativeAccounting"].sort(),
      );
    assert.ok(!/private-fixture|Lost protected|请检查/.test(JSON.stringify(rows)));
  });

test("refusal then successful fallback records both actual models, not a fallback-labelled aggregate", async () => {
  const f = fixture();
  f.respond = async ({ index }) =>
    index
      ? reply("Check the code.", { usage: usage(2) })
      : reply("", { rawStopReason: "refusal", stopReason: "error" });
  assert.equal((await f.input(event(), f.ctx)).action, "transform");
  assert.deepEqual(
    f.receipts().map((row) => [row.model, row.usage.totalTokens]),
    [
      ["claude-opus-5", 10],
      ["claude-sonnet-5", 20],
    ],
  );
});

test("transport throws, absent/invalid usage and cancellations are unreported, never estimated", async () => {
  const f = fixture();
  f.respond = async () => {
    throw new Error("network fixture failure");
  };
  await f.input(event(), f.ctx);
  assert.deepEqual(
    f.receipts().map((r) => [r.usage, r.status]),
    [
      [null, "error"],
      [null, "error"],
    ],
  );
  f.respond = async () => reply("Valid text", { usage: undefined });
  await f.input(event(), f.ctx);
  assert.equal(f.receipts().at(-1).usage, null);
  f.respond = async () => reply("", { stopReason: "aborted", usage: usage(5) });
  await f.input(event(), f.ctx);
  assert.deepEqual(f.receipts().at(-1).usage, usage(5));
  assert.equal(f.receipts().at(-1).status, "cancelled");
  assert.equal(f.requests.length, 4);
});

test("numeric Usage is strict, bounded to known fields, detached, and preserves reported zeros", () => {
  const value = { ...usage(), text: "not stored", cost: { ...usage().cost, secret: "not stored" } };
  assert.deepEqual(numericUsage(value), usage());
  const copy = numericUsage(value);
  value.cost.total = 100;
  assert.notEqual(copy.cost.total, value.cost.total);
  assert.deepEqual(numericUsage(usage(0)), usage(0));
  for (const bad of [
    null,
    {},
    { input: 1 },
    { ...usage(), totalTokens: Infinity },
    { ...usage(), input: -1 },
    { ...usage(), output: "2" },
    { ...usage(), reasoning: NaN },
    { ...usage(), cost: {} },
  ])
    assert.equal(numericUsage(bad), null);
});

test("cache hits, preflight/config/model failures and disabled directions never create receipts", async () => {
  const f = fixture({ cacheEnabled: true });
  await f.input(event(), f.ctx);
  await f.input(event(), f.ctx);
  await f.input(event("English prompt."), f.ctx);
  await f.input(event("报告.md"), f.ctx);
  await f.output(answer("已经完成。"), f.ctx);
  f.config.enabled = false;
  f.config.outputEnabled = false;
  await f.input(event("新的中文"), f.ctx);
  await f.output(answer(), f.ctx);
  assert.equal(f.receipts().length, 1);
  assert.equal(f.requests.length, 1);
  f.config.enabled = true;
  f.config.model = "missing";
  f.config.provider = "fixture";
  f.ctx.modelRegistry.find = () => undefined;
  await f.input(event("新的中文"), f.ctx);
  assert.equal(f.receipts().length, 1);
});

test("concurrent output parts retain every returned usage despite failed validation and sibling cancellation", async () => {
  const f = fixture(),
    releases = [];
  f.respond = ({ index }) =>
    new Promise((resolve) => {
      releases[index] = resolve;
    });
  const pending = f.output(
    answer(Array.from({ length: 4 }, () => "A long fixture sentence. ".repeat(60)).join("\n\n")),
    f.ctx,
  );
  await until(() => releases.length === 4);
  releases[0](reply("First part.", { usage: usage(1) }));
  releases[1](reply("", { usage: usage(2), content: [] }));
  await until(() => releases.length === 5); // The failed part's one retry.
  releases[4](reply("", { usage: usage(5), content: [] }));
  await pending;
  assert.ok(f.requests[2].options.signal.aborted);
  releases[2](reply("Late part.", { usage: usage(3) }));
  releases[3](reply("Late part.", { usage: usage(4) }));
  await until(() => f.receipts().length === 5);
  assert.equal(
    f.receipts().reduce((sum, r) => sum + r.usage.totalTokens, 0),
    150,
  );
  assert.ok(f.receipts().every((r) => r.direction === "output"));
  assert.equal(f.receipts().filter((r) => r.status === "cancelled").length, 2);
  assert.equal(f.entries.find((e) => e.customType === "output-translation").data.status, "failed");
});

test("explicit cancellation keeps late returned usage; unresolved cancellation stays explicitly pending", async () => {
  const f = fixture(),
    release = Promise.withResolvers();
  f.respond = () => release.promise;
  const pending = f.input(event(), f.ctx);
  await until(() => f.requests.length === 1);
  f.input.cancel();
  await pending;
  assert.match(f.ledger.summary(f.ctx), /Awaiting provider usage: 1 \(1 cancelled\/timed out\)/);
  release.resolve(reply("Discarded text", { usage: usage(7) }));
  await until(() => f.receipts().length === 1);
  assert.deepEqual([f.receipts()[0].status, f.receipts()[0].usage], ["cancelled", usage(7)]);
  assert.equal(f.entries.filter((e) => e.customType === "prompt-translation").at(-1).data.status, "cancelled");
});

test("deadline retries have distinct IDs; late returned usage is still counted without reviving input", async () => {
  const f = fixture({ timeoutMs: 5 }),
    release = Promise.withResolvers();
  f.respond = ({ index }) => (index ? Promise.resolve(reply("Recovered.", { usage: usage(2) })) : release.promise);
  assert.equal((await f.input(event(), f.ctx)).action, "transform");
  release.resolve(reply("Late text", { usage: usage(3) }));
  await until(() => f.receipts().length === 2);
  assert.deepEqual(
    f.receipts().map((r) => [r.status, r.usage.totalTokens]),
    [
      ["completed", 20],
      ["timeout", 30],
    ],
  );
  assert.equal(new Set(f.receipts().map((r) => r.requestId)).size, 2);
});

test("navigation seals unknown attempts on the original branch and whole-session totals survive reload", async () => {
  const f = fixture();
  await f.input(event(), f.ctx);
  const oldBranch = [...f.branch],
    release = Promise.withResolvers();
  f.respond = () => release.promise;
  const pending = f.input(event("另一个输入"), f.ctx);
  await until(() => f.requests.length === 2);
  f.ledger.invalidate();
  f.input.invalidate();
  const sealed = f.receipts().at(-1);
  assert.deepEqual([sealed.status, sealed.usage], ["interrupted", null]);
  assert.equal(f.entries.at(-1).parentId, oldBranch.at(-1).id);
  f.branch = []; // Host moves only after the pre-navigation hook.
  release.resolve(reply("Late text", { usage: usage(99) }));
  await pending;
  await tick();
  assert.equal(f.receipts().length, 2);
  assert.equal(f.branch.length, 0);
  const reloaded = createUsageAccounting(f.pi);
  assert.match(reloaded.summary(f.ctx), /input: 2 attempts · 10 reported tokens/);
  f.entries.push(structuredClone(f.entries.find((e) => e.customType === USAGE_ENTRY_TYPE)));
  f.entries.push({ type: "custom", customType: "prompt-translation", data: { usage: usage(100) } });
  assert.match(reloaded.summary(f.ctx), /input: 2 attempts · 10 reported tokens/);
});

for (const stale of ["session ID", "manager", "branch", "throwing context", "dispose"])
  test(`late ${stale} result never appends into a new owner`, async () => {
    const f = fixture();
    f.pi.appendEntry("anchor", {});
    const release = Promise.withResolvers();
    f.respond = () => release.promise;
    const pending = f.complete();
    if (stale === "session ID") f.id = "replacement";
    else if (stale === "manager") f.ctx.sessionManager = { ...f.ctx.sessionManager };
    else if (stale === "branch") f.branch = [];
    else if (stale === "throwing context")
      Object.defineProperty(f.ctx, "sessionManager", {
        get() {
          throw new Error("Disposed");
        },
      });
    else f.ledger.dispose();
    const before = f.entries.length;
    release.resolve(reply());
    await pending;
    assert.equal(f.entries.length, before);
  });

for (const partial of [false, true])
  test(`receipt persistence failure (${partial ? "after" : "before"} host memory append) never retries a provider call`, async () => {
    const f = fixture(),
      append = f.pi.appendEntry;
    f.pi.appendEntry = (type, data) => {
      if (type !== USAGE_ENTRY_TYPE) return append(type, data);
      if (partial) append(type, data);
      throw new Error("disk unavailable");
    };
    assert.equal((await f.input(event(), f.ctx)).action, "transform");
    assert.equal(f.requests.length, 1);
    assert.match(f.ledger.summary(f.ctx), /input: 1 attempts · 10 reported tokens/);
    assert.match(f.ledger.summary(f.ctx), /persistence warnings: 1/);
    assert.ok(f.notices.some(([text]) => /usage may be lost/.test(text)));
  });

test("subagent mixed tasks, failed previews and child report translations each own receipts; duplicates cost nothing", async (t) => {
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
  assert.equal(f.receipts().length, 2);
  const end = {
    toolName: "subagent",
    toolCallId: "call",
    result: {
      details: {
        mode: "single",
        results: [
          {
            agent: "worker",
            task: "Public task",
            exitCode: 0,
            messages: [answer().message],
          },
        ],
      },
    },
  };
  await f.subagents.toolEnd(end, f.ctx);
  await f.subagents.toolEnd(end, f.ctx);
  assert.equal(f.receipts().length, 3);
  f.respond = async () => reply("", { usage: usage(4), content: [] });
  const failure = {
    toolName: "subagent",
    toolCallId: "failed-preview",
    input: { agent: "worker", task: "English task." },
  };
  assert.equal(await f.subagents.toolCall(failure, f.ctx), undefined);
  assert.equal(f.receipts().length, 5);
  assert.equal(
    f.receipts().reduce((sum, r) => sum + r.usage.totalTokens, 0),
    140,
  );
  assert.ok(f.receipts().every((r) => r.direction === "subagent"));
});

test("subagent chain operator validation occurs after per-attempt accounting", async (t) => {
  const f = fixture();
  t.after(() => f.subagents.dispose());
  f.respond = async () => reply("Missing operator.");
  const call = {
    toolName: "subagent",
    toolCallId: "chain",
    input: { chain: [{ agent: "worker", task: "请检查 {previous}" }] },
  };
  assert.equal((await f.subagents.toolCall(call, f.ctx)).block, true);
  assert.equal(f.receipts().length, 1);
  assert.deepEqual(f.receipts()[0].usage, usage());
});

for (const tasks of [
  Array.from({ length: 9 }, () => ({ agent: "w", task: "English task." })),
  Array.from({ length: 9 }, () => ({ agent: "w", task: "请检查代码。" })),
  [
    { agent: "w", task: "English task." },
    { agent: "w", task: 1 },
  ],
  Array(2),
])
  test("invalid/oversized parallel batch is rejected before previews or receipts", async () => {
    const f = fixture(),
      input = { tasks },
      before = structuredClone(input);
    assert.equal(subagentTasks(input), undefined);
    const result = await f.subagents.toolCall({ toolName: "subagent", toolCallId: "bad", input }, f.ctx);
    assert.equal(result.block, true);
    assert.match(result.reason, /1–8 tasks/);
    assert.deepEqual(input, before);
    assert.equal(f.requests.length, 0);
    assert.equal(f.entries.length, 0);
    f.config.enabled = false;
    assert.equal(await f.subagents.toolCall({ toolName: "subagent", toolCallId: "bad", input }, f.ctx), undefined);
  });

test("eight parallel tasks remain valid and sequential; no concurrency redesign", async (t) => {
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
  assert.equal(f.receipts().length, 8);
});

test("usage command is read-only and reports separate totals even without reading translation config", async () => {
  const f = fixture(),
    commands = new Map();
  await f.input(event(), f.ctx);
  createControls(
    { ...f.pi, on() {}, registerShortcut() {}, registerCommand: (name, command) => commands.set(name, command) },
    { getUsage: (ctx) => f.ledger.summary(ctx) },
  );
  await commands.get("translator").handler("usage", f.ctx);
  assert.match(f.notices.at(-1)[0], /separate from Pi native totals/);
  assert.match(f.notices.at(-1)[0], /before the first conversation message/);
  assert.equal(f.requests.length, 1);
  await commands.get("translator").handler("usage extra", f.ctx);
  assert.equal(f.notices.at(-1)[1], "warning");
});
