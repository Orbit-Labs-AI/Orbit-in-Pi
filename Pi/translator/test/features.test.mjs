import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { runBridge } from "../claude-code/bridge.mjs";
import { importHistory } from "../import-history.mjs";
import { createControls } from "../pi/controls.mjs";
import { sessionHistory } from "../pi/history.mjs";
import { createOutputHandler } from "../pi/output.mjs";
import { DEFAULTS, LANGUAGE_INSTRUCTION, submittedPrompt, translateOutput, translatePrompt } from "../shared/core.mjs";
import { appendRecord, CONTRACT, createHistory, readRecords } from "../shared/history.mjs";
import { modelCalls } from "./fixtures/model-calls.mjs";
const defaultsDir = mkdtempSync(join(tmpdir(), "translation-feature-defaults-"));
const testEnv = {
  TRANSLATOR_CONFIG: join(defaultsDir, "missing.json"),
  TRANSLATOR_DISABLE: "0",
  TRANSLATOR_NO_PERSIST: "0",
};
const previousEnv = Object.fromEntries(Object.keys(testEnv).map((key) => [key, process.env[key]]));
Object.assign(process.env, testEnv);
after(() => {
  for (const [key, value] of Object.entries(previousEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(defaultsDir, { recursive: true, force: true });
});
const config = { ...DEFAULTS };
const answer = (text) => ({ stopReason: "stop", content: [{ type: "text", text }] });
const success = (original, translated) => ({ status: "translated", original, translated, requestId: "first" });

test("exact prompt history is durable, concurrent-appended, versioned, and suffix independent", async () => {
  const dir = mkdtempSync(join(tmpdir(), "translation-history-"));
  try {
    const path = join(dir, "history", "input.jsonl");
    const a = createHistory(path),
      b = createHistory(path);
    a.put(success("  请检查\r\n", "Please check."));
    b.put(success("再检查", "Check again."));
    assert.equal(a.get("再检查").translated, "Check again.");
    assert.equal(b.get("  请检查\r\n").requestId, "first");
    assert.equal(a.get("请检查"), undefined, "No whitespace normalization or fuzzy cache matches");
    appendRecord(path, { ...success("旧契约", "Stale"), contract: "invalid" });
    assert.equal(a.get("旧契约"), undefined);
    assert.equal(statSync(path).mode & 0o777, 0o600);
    const result = await translatePrompt("  请检查\r\n", {
      config,
      history: createHistory(path),
      complete: () => assert.fail("cached"),
    });
    assert.equal(result.reused, true);
    assert.equal(result.usage, undefined, "Replays must not double-count billed usage");
    assert.equal(
      submittedPrompt(result.text, { appendLanguageInstruction: true }),
      result.text + "\n\n" + LANGUAGE_INSTRUCTION,
    );
    assert.equal(submittedPrompt(result.text, { appendLanguageInstruction: false }), result.text);
    const bypass = await translatePrompt("  请检查\r\n", {
      config: { ...config, enabled: false },
      history: a,
      complete: () => assert.fail(),
    });
    assert.equal(bypass.text, "  请检查\r\n");
    assert.equal(bypass.status, "skipped");
    a.put({ original: "失败", status: "failed", translated: "Wrong" });
    assert.equal(a.get("失败"), undefined);
    assert.equal(readRecords(path).length, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("disk and active-branch caches reuse residual Chinese without a semantic recheck or a model call", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "translation-cache-language-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const original = "请检查 报告.md 和 ./资料/说明.md，再比较 报告.md";
  const translated = "Please 检查 报告.md and ./资料/说明.md, then compare 报告.md";
  const path = join(dir, "input.jsonl");
  createHistory(path).put(success(original, translated));
  const ctx = {
    sessionManager: {
      getSessionFile: () => undefined,
      getSessionId: () => "cache-language",
      getBranch: () => [{ type: "custom", customType: "prompt-translation", data: success(original, translated) }],
    },
  };
  for (const history of [createHistory(path), sessionHistory(ctx, new Map())]) {
    let calls = 0;
    const result = await translatePrompt(original, {
      config,
      history,
      complete: () => {
        calls++;
        assert.fail("A valid cache hit must not call a model");
      },
    });
    assert.equal(result.status, "translated");
    assert.equal(result.reused, true);
    assert.equal(result.text, translated);
    assert.equal(result.usage, undefined);
    assert.equal(calls, 0);
  }
});

test("installed command follows its symlink, preserves config fields, and changes only the requested mode", () => {
  const dir = mkdtempSync(join(tmpdir(), "translation-control-"));
  try {
    const path = join(dir, "config.json");
    writeFileSync(path, JSON.stringify({ provider: "existing", model: "existing", outputEnabled: true }));
    const command = join(dir, "translator");
    symlinkSync(fileURLToPath(new URL("../control.mjs", import.meta.url)), command);
    const result = spawnSync(process.execPath, [command, "instruction", "on"], {
      encoding: "utf8",
      env: { ...process.env, TRANSLATOR_CONFIG: path },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Instruction ON/);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), {
      provider: "existing",
      model: "existing",
      outputEnabled: true,
      appendLanguageInstruction: true,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("legacy history import is idempotent and leaves host session bytes untouched", () => {
  const dir = mkdtempSync(join(tmpdir(), "translation-import-"));
  try {
    const path = join(dir, "session.jsonl");
    const bytes =
      JSON.stringify({ type: "custom", customType: "prompt-translation", data: success("旧输入", "Old input") }) + "\n";
    writeFileSync(path, bytes);
    const store = createHistory();
    assert.equal(importHistory(dir, store), 1);
    assert.equal(importHistory(dir, store), 0);
    assert.equal(readFileSync(path, "utf8"), bytes);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pre-cache session entries are reused on the active branch; no-session does not read disk", () => {
  const ctx = {
    sessionManager: {
      getSessionFile: () => undefined,
      getSessionId: () => "mem",
      getBranch: () => [{ type: "custom", customType: "prompt-translation", data: success("旧输入", "Old input") }],
    },
  };
  const stores = new Map();
  assert.equal(sessionHistory(ctx, stores).get("旧输入").translated, "Old input");
  ctx.sessionManager.getBranch = () => [];
  assert.equal(sessionHistory(ctx, stores).get("旧输入"), undefined);
});

test("output translation has only public final text, protects literals, and is independently controlled", async () => {
  const original = "Please check `src/组件.ts`.\n```js\nconst x = 'English literal';\n```\nThen explain.";
  let calls = 0;
  const complete = (ctx) => {
    calls++;
    assert.equal(ctx.messages.length, 1);
    assert.equal(ctx.tools, undefined);
    return answer(
      ctx.messages[0].content[0].text.replace("Please check", "请检查").replace("Then explain.", "然后解释。"),
    );
  };
  const result = await translateOutput(original, {
    config: { ...config, enabled: false, outputEnabled: true },
    complete,
  });
  assert.equal(result.status, "translated");
  assert.match(result.text, /const x = 'English literal'/);
  assert.match(result.text, /src\/组件.ts/);
  for (const text of [
    "已经是中文。",
    "已经完成，PR #3 已合并。",
    "`src/组件.ts`",
    "```ts\nconsole.log('hello')\n```",
    "`literal` https://example.com",
  ]) {
    assert.equal(
      (await translateOutput(text, { config: { ...config, outputEnabled: true }, complete })).status,
      "skipped",
    );
  }
  assert.equal(calls, 1);
  assert.equal((await translateOutput("English", { config, complete })).status, "skipped");
  const unchanged = await translateOutput("English", {
    config: { ...config, outputEnabled: true },
    complete: () => {
      calls++;
      return answer("English");
    },
  });
  assert.equal(unchanged.status, "translated");
  assert.equal(unchanged.text, "English");
  assert.equal(calls, 2, "A finished reply without Han makes exactly one call, not a repair");
});

test("output hook ignores tool turns, thinking, aborts and duplicate delivery; never mutates assistant", async () => {
  const entries = [],
    calls = [];
  const pi = { appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }) };
  const ctx = {
    model: { provider: "test", id: "test" },
    hasUI: true,
    mode: "tui",
    ui: { setStatus() {}, notify() {} },
    sessionManager: {
      getSessionFile: () => undefined,
      getSessionId: () => "id",
      getLeafId: () => "end",
      getBranch: () => entries,
    },
    modelRegistry: {
      streamSimple: (_model, request) => {
        calls.push(request);
        return { result: async () => answer("这是最终答案。") };
      },
    },
  };
  const handle = createOutputHandler(pi, {
    getConfig: () => ({ ...config, outputEnabled: true }),
    calls: modelCalls(pi),
  });
  const message = {
    role: "assistant",
    stopReason: "stop",
    content: [
      { type: "thinking", thinking: "PRIVATE" },
      { type: "text", text: "The final answer." },
    ],
  };
  const original = structuredClone(message);
  await handle({ outcome: "aborted", message }, ctx);
  await handle({ outcome: "completed", message: { ...message, stopReason: "toolUse" } }, ctx);
  await handle({ outcome: "completed", message, messageEntryId: "row" }, ctx);
  await handle({ outcome: "completed", message, messageEntryId: "row" }, ctx);
  assert.equal(calls.length, 1);
  assert.ok(!JSON.stringify(calls).includes("PRIVATE"));
  assert.deepEqual(message, original);
  assert.equal(entries[0].data.original, "The final answer.");
  assert.equal(entries[0].data.translated, "这是最终答案。");
});

test("commands and keyboard shortcuts persist independent, branch-relative modes without editing history", async () => {
  const entries = [],
    commands = new Map(),
    shortcuts = new Map(),
    events = new Map();
  const pi = {
    registerCommand: (n, h) => commands.set(n, h),
    registerShortcut: (n, h) => shortcuts.set(n, h),
    on: (name, handler) => events.set(name, handler),
    appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
  };
  const ctx = {
    hasUI: true,
    ui: {
      notify() {},
      setStatus() {},
      setEditorText() {
        assert.fail("do not edit history");
      },
    },
    sessionManager: { getBranch: () => entries },
  };
  const modes = createControls(pi, { calls: modelCalls(pi) });
  await shortcuts.get(process.platform === "darwin" ? "ctrl+shift+n" : "ctrl+alt+t").handler(ctx);
  assert.equal(modes.getConfig(ctx).enabled, false);
  assert.deepEqual([...commands.keys()], ["translator"]);
  await commands.get("translator").handler("output on", ctx);
  await commands.get("translator").handler("instruction on", ctx);
  assert.equal(modes.getConfig(ctx).enabled, false);
  assert.equal(modes.getConfig(ctx).outputEnabled, true);
  assert.equal(modes.getConfig(ctx).appendLanguageInstruction, true);
  ctx.sessionManager.getBranch = () => [];
  events.get("session_tree")({}, ctx);
  assert.equal(modes.getConfig(ctx).enabled, true, "Do not carry abandoned branch settings across branches");
});

test("Claude worker records before calling, shares cache, records exact submitted suffix, and fails closed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "translation-bridge-"));
  const previous = process.env.TRANSLATOR_CONFIG;
  process.env.TRANSLATOR_CONFIG = join(dir, "config.json");
  writeFileSync(process.env.TRANSLATOR_CONFIG, JSON.stringify(config));
  try {
    const input = {
      operation: "input",
      text: "请检查",
      sessionId: "claude-test",
      modes: { appendLanguageInstruction: true },
    };
    let calls = 0;
    const complete = () => {
      calls++;
      assert.equal(readRecords(join(dir, "claude-sessions", "claude-test.jsonl")).at(-1).status, "started");
      return answer("Please check.");
    };
    const first = await runBridge(input, { complete });
    assert.equal(first.data.contract, CONTRACT);
    assert.equal(first.text, first.data.submitted);
    assert.equal(first.data.translated, "Please check.");
    assert.match(first.text, /Simplified Chinese/);
    const second = await runBridge({ ...input, sessionId: "other", modes: {} }, { complete });
    assert.equal(second.reused, true);
    assert.equal(second.text, "Please check.");
    assert.equal(calls, 1);
    const fail = await runBridge(
      { ...input, text: "新的输入" },
      {
        complete: () => {
          throw new Error("offline");
        },
      },
    );
    assert.equal(fail.status, "failed");
    assert.equal(fail.text, undefined);
    assert.ok(readFileSync(join(dir, "claude-sessions", "claude-test.jsonl"), "utf8").includes("新的输入"));
    await assert.rejects(() => runBridge({ ...input, sessionId: "../escape" }), /Invalid session/);
  } finally {
    if (previous === undefined) delete process.env.TRANSLATOR_CONFIG;
    else process.env.TRANSLATOR_CONFIG = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});
