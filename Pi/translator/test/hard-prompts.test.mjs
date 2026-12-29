import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { runBridge } from "../claude-code/bridge.mjs";
import { createInputHandler } from "../pi/input.mjs";
import { createOutputHandler } from "../pi/output.mjs";
import { evaluateCorpus } from "../scripts/eval-corpus.mjs";
import {
  DEFAULTS,
  LANGUAGE_INSTRUCTION,
  canReuseTranslation,
  protectLiterals,
  translateOutput,
  translatePrompt,
} from "../shared/core.mjs";
import { needsTranslation, splitLiterals } from "../shared/literals.mjs";
import { freshHooks } from "./fixtures/claude-module.mjs";
import { INPUT_CASES, OUTPUT_CASES, OUTPUT_SKIPS } from "./fixtures/hard-prompts.mjs";
import { modelCalls } from "./fixtures/model-calls.mjs";
import { referenceTranslator } from "./fixtures/reference-translator.mjs";

// The corpus runs through every path a prompt takes: the whitelist, the shared
// core, Pi's input/output handlers, the Claude worker's native protocol, and the
// Claude mod wired to that worker in-process. The model is a deterministic
// reference translator; the real binaries run a sample in the integration tests.
const dir = mkdtempSync(join(tmpdir(), "translator-corpus-"));
const configPath = join(dir, "config.json");
Object.assign(process.env, {
  TRANSLATOR_CONFIG: configPath,
  TRANSLATOR_DISABLE: "0",
  TRANSLATOR_NO_PERSIST: "1",
  TRANSLATOR_PI: "/no-pi-installed",
});
const writeConfig = (values = {}) =>
  writeFileSync(configPath, JSON.stringify({ cacheEnabled: false, outputEnabled: true, ...values }));
writeConfig();
after(() => rmSync(dir, { recursive: true, force: true }));

const config = Object.freeze({ ...DEFAULTS, cacheEnabled: false, outputEnabled: true });
const toEnglish = referenceTranslator(INPUT_CASES, "english");
const toChinese = referenceTranslator(OUTPUT_CASES, "chinese");
const answer = (text) => ({ stopReason: "stop", content: [{ type: "text", text }] });
const messageText = (context) => context.messages[0].content[0].text;

test("the corpus is large and varied enough to mean something", () => {
  assert.ok(INPUT_CASES.length >= 40);
  assert.equal(new Set(INPUT_CASES.map((item) => item.id)).size, INPUT_CASES.length);
  assert.ok(
    INPUT_CASES.filter((item) => item.literals.length === 0).length >= 10,
    "Many cases are the translator's alone",
  );
  assert.ok(INPUT_CASES.filter((item) => item.literals.length > 1).length >= 6, "Many cases mask several literals");
});

test("the reference translator preserves repeated and overlapping filenames and rejects changed literal bytes", () => {
  const source = "请检查 报告.md 和 src/报告.md，再比较 报告.md 与 配置-e\u0301.json";
  const english = "Inspect 报告.md and src/报告.md, then compare 报告.md with 配置-e\u0301.json.";
  const prepared = protectLiterals(source);
  const item = { id: "overlapping-literal-fixture", source, english };
  assert.equal(prepared.restore(referenceTranslator([item], "english")(prepared.text)), english);
  for (const invalid of [
    english.replace("报告.md", "report.md"),
    english.replace("src/报告.md", "src/report.md"),
    english.replace("配置-e\u0301.json", "配置-é.json"),
    `${english} 报告.md`,
  ]) {
    assert.throws(
      () => referenceTranslator([{ ...item, english: invalid }], "english")(prepared.text),
      /Reference (?:changes or omits|duplicates) a protected literal/u,
    );
  }
});

for (const item of INPUT_CASES) {
  test(`corpus whitelist and gates: ${item.id}`, () => {
    const literals = splitLiterals(item.source)
      .filter((part) => part.literal)
      .map((part) => part.text);
    assert.deepEqual(literals, item.literals, "Exactly the listed spans are masked");
    assert.equal(needsTranslation(item.source), true);
    assert.equal(
      needsTranslation(item.english),
      Boolean(item.uncertainChinese),
      "The reference reads as English, unless it keeps Chinese the gate reads as prose",
    );
    assert.equal(canReuseTranslation(item.source, item.english), true);
    const { text, restore } = protectLiterals(item.source);
    assert.equal(restore(text), item.source);
    for (const value of literals) assert.equal(text.includes(value), false, "No masked byte reaches the translator");
  });

  test(`corpus core: reference, residual Chinese and echoed replies each finish in one call: ${item.id}`, async () => {
    for (const [reply, expected] of [
      [(text) => toEnglish(text), item.english],
      [(text) => `请注意 ${toEnglish(text)}`, `请注意 ${item.english}`],
      [(text) => text, item.source],
    ]) {
      let calls = 0;
      const result = await translatePrompt(item.source, {
        config,
        complete: (context) => {
          calls++;
          assert.equal(context.messages.length, 1, "Only the masked source is sent, never a semantic review");
          return answer(reply(messageText(context)));
        },
      });
      assert.equal(result.status, "translated", result.error);
      assert.equal(result.text, expected);
      assert.equal(calls, 1);
      assert.equal(Object.hasOwn(result, "repaired"), false);
    }
  });

  test(`corpus on Pi: the input handler submits the reference: ${item.id}`, async () => {
    const entries = [],
      branch = [];
    const ctx = {
      model: { provider: "test", id: "translator", reasoning: true },
      mode: "rpc",
      hasUI: false,
      sessionManager: {
        getSessionFile: () => undefined,
        getSessionId: () => "corpus",
        getLeafId: () => null,
        getBranch: () => branch,
      },
      ui: { notify() {}, setStatus() {} },
      modelRegistry: {
        find: (provider, id) => ({ provider, id }),
        streamSimple: (_model, context) => ({ result: async () => answer(toEnglish(messageText(context))) }),
      },
    };
    const handle = createInputHandler(
      { appendEntry: (...args) => entries.push(args) },
      { getConfig: () => ({ ...config, appendLanguageInstruction: true }), calls: modelCalls() },
    );
    const result = await handle({ text: item.source, source: "interactive", images: [] }, ctx);
    assert.deepEqual(result, {
      action: "transform",
      text: `${item.english}\n\n${LANGUAGE_INSTRUCTION}`,
      images: [],
      languageInstruction: LANGUAGE_INSTRUCTION,
    });
    assert.equal(entries.length, 0, "No card before the transformed input is delivered");
    const message = { role: "user", content: result.text, timestamp: Date.now() };
    handle.messageStart({ message }, ctx);
    handle.messageEnd({ message }, ctx);
    branch.push({ type: "message", id: "corpus-user", message });
    handle.flush(ctx);
    assert.equal(entries.at(-1)[1].original, item.source, "The original stays on the display-only card");
    assert.equal(entries.at(-1)[1].translated, item.english);
  });

  test(`corpus on Claude: the worker's native protocol returns the reference: ${item.id}`, async () => {
    const prepared = await runBridge({
      operation: "input",
      sessionId: "corpus-session",
      model: "claude-corpus",
      text: item.source,
      modes: {},
    });
    assert.equal(prepared.status, "prepared");
    for (const value of item.literals) assert.equal(prepared.request.prompt.includes(value), false);
    const marker = prepared.continuation.endMarkers[0];
    const result = await runBridge({
      operation: "finish",
      sessionId: "corpus-session",
      continuation: prepared.continuation,
      response: { isAnswered: true, text: `${toEnglish(prepared.request.prompt)}\n${marker}` },
    });
    assert.equal(result.status, "translated", result.error);
    assert.equal(result.text, item.english);
  });
}

// The Claude mod with the real worker in-process: prompt.submit → worker →
// $.model.complete → worker → next(e) with the typed text, whose stored row
// (session.append, door prompt) the mod rewrites to the English, as in Claude Code.
let instance = 0;
async function claudeMod({ model } = {}) {
  const { register } = await freshHooks();
  const hooks = [];
  const on = (event, match, run) => {
    if (typeof match === "function") {
      run = match;
      match = {};
    }
    const hook = { event, match, run };
    hooks.push(hook);
    return {
      catch: (handle) => {
        hook.handle = handle;
      },
    };
  };
  const h = { completions: [], notices: [] };
  const work = async (stdin) => JSON.stringify(await runBridge(JSON.parse(stdin)));
  const $ = {
    env: { get: async (name) => (name === "TRANSLATOR_NO_PERSIST" ? "1" : dir) },
    session: {
      id: async () => "corpus-session",
      model: async () => "claude-corpus",
      append: async ({ message }) => {
        h.notices.push(message);
        return { uuid: `notice-${h.notices.length}` };
      },
    },
    store: { get: async () => undefined, set: async () => {} },
    state: { get: async () => ({ value: undefined, version: 0 }), set: async () => ({ isSet: true, version: 1 }) },
    command: { register: async () => {} },
    clock: {
      after: (ms, run) => {
        const timer = setTimeout(run, ms);
        timer.unref();
        return { cancel: () => clearTimeout(timer) };
      },
    },
    model: {
      complete: async (request) => {
        h.completions.push(request);
        const marker = request.system.match(/__TRANSLATION_END_[a-f0-9]{32}__/u)[0];
        return { isAnswered: true, text: `${(model || toEnglish)(request.prompt, h.completions.length)}\n${marker}` };
      },
    },
    ui: { invalidate: () => {}, toast: async () => {}, status: async () => {} },
    process: {
      run: async (_argv, { stdin }) => ({ stdout: await work(stdin), exitCode: 0 }),
      spawn: ({ input }) => {
        let yielded = false;
        return {
          result: Promise.resolve(),
          next: async () =>
            yielded
              ? { done: true, value: { code: 0, signal: null } }
              : ((yielded = true), { done: false, value: { stream: "stdout", text: await work(input) } }),
          return: async () => ({ done: true, value: { code: null, signal: "SIGTERM" } }),
        };
      },
    },
  };
  register(on, { bridgePath: "/corpus-bridge.mjs" });
  const submit = hooks.find((hook) => hook.event === "prompt.submit");
  const store = hooks.find((hook) => hook.event === "session.append" && hook.match?.door === "prompt");
  h.submit = async (text) => {
    let sent;
    // The engine stores the person's prompt row inside next(); the model reads the stored row.
    const next = Object.assign(
      async (e) => {
        next.called = true;
        const row = {
          door: "prompt",
          origin: { kind: "human" },
          message: { type: "user", content: [{ type: "text", text: e.text }] },
        };
        await store.run($, row, async (stored) => {
          sent = { text: stored.message.content.map((block) => block.text).join("\n") };
          return { uuid: `row-${++instance}`, message: stored.message };
        });
        return { text: e.text };
      },
      { called: false },
    );
    const e = { text, origin: { kind: "composer" } };
    let result;
    try {
      result = await submit.run($, e, next);
    } catch {
      result = await submit.handle($, e, next);
    }
    return { result, sent };
  };
  return h;
}

test("corpus on the Claude mod: every prompt reaches the main model as the reference English", async () => {
  const h = await claudeMod();
  for (const item of INPUT_CASES) {
    const { sent, result } = await h.submit(item.source);
    assert.equal(result.drop, undefined, `${item.id}: ${result.drop}`);
    assert.equal(sent?.text, item.english, item.id);
  }
  assert.equal(h.completions.length, INPUT_CASES.length, "One isolated completion per prompt");
  assert.ok(h.completions.every((request) => request.model === "claude-corpus"));
});

test("corpus on the Claude mod: residual Chinese and echoes are accepted once, corrupt markers are dropped once", async () => {
  const item = INPUT_CASES.find((entry) => entry.id === "screenshot-url-glued");
  const residual = await claudeMod({ model: (prompt) => `请注意 ${toEnglish(prompt)}` });
  assert.equal((await residual.submit(item.source)).sent?.text, `请注意 ${item.english}`);
  assert.equal(residual.completions.length, 1);

  const echo = await claudeMod({ model: (prompt) => prompt });
  assert.equal((await echo.submit(item.source)).sent?.text, item.source);
  assert.equal(echo.completions.length, 1);

  const corrupt = await claudeMod({ model: (prompt) => toEnglish(prompt).replace(/__PT_[a-f0-9]{8}_\d+__/u, "") });
  const dropped = await corrupt.submit(item.source);
  assert.equal(dropped.sent, undefined, "A missing literal still blocks the main model");
  assert.match(dropped.result.drop, /Prompt NOT sent: .*protected literals/u);
  assert.equal(corrupt.completions.length, 1, "No repair call after literal corruption");
});

test("corpus on the Claude mod: the Instruction line follows the reference", async (t) => {
  writeConfig({ appendLanguageInstruction: true });
  t.after(() => writeConfig());
  const h = await claudeMod();
  const item = INPUT_CASES.find((entry) => entry.id === "inline-math");
  assert.equal((await h.submit(item.source)).sent.text, `${item.english}\n\n${LANGUAGE_INSTRUCTION}`);
});

for (const item of OUTPUT_CASES) {
  test(`corpus output on core, Pi and the Claude worker: ${item.id}`, async () => {
    assert.deepEqual(
      splitLiterals(item.source)
        .filter((part) => part.literal)
        .map((part) => part.text),
      item.literals,
    );
    assert.equal(needsTranslation(item.source, { output: true }), true);
    const core = await translateOutput(item.source, {
      config,
      complete: (context) => answer(toChinese(messageText(context))),
    });
    assert.equal(core.status, "translated", core.error);
    assert.equal(core.text, item.chinese);

    const entries = [];
    const ctx = {
      mode: "rpc",
      hasUI: false,
      model: { provider: "host", id: "main", reasoning: true },
      ui: { notify() {}, setStatus() {} },
      sessionManager: {
        getSessionId: () => "corpus",
        getSessionFile: () => undefined,
        getLeafId: () => "leaf",
        getBranch: () => entries,
      },
      modelRegistry: {
        find: (provider, id) => ({ provider, id }),
        streamSimple: (_model, context) => ({ result: async () => answer(toChinese(messageText(context))) }),
      },
    };
    const handle = createOutputHandler(
      { appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }) },
      { getConfig: () => config, calls: modelCalls() },
    );
    const message = { role: "assistant", stopReason: "stop", content: [{ type: "text", text: item.source }] };
    await handle({ outcome: "completed", message, messageEntryId: "answer" }, ctx);
    assert.equal(entries.at(-1).data.translated, item.chinese);
    assert.equal(message.content[0].text, item.source, "The answer itself is never changed");

    const prepared = await runBridge({
      operation: "output",
      sessionId: "corpus-session",
      model: "claude-corpus",
      text: item.source,
    });
    assert.equal(prepared.status, "prepared");
    const result = await runBridge({
      operation: "finish",
      sessionId: "corpus-session",
      continuation: prepared.continuation,
      response: {
        isAnswered: true,
        text: `${toChinese(prepared.request.prompt)}\n${prepared.continuation.endMarkers[0]}`,
      },
    });
    assert.equal(result.status, "translated", result.error);
    assert.equal(result.data.translated, item.chinese);
  });
}

test("live evaluation translates output cases and never counts a skipped answer as a pass", async () => {
  const lines = [];
  const counts = await evaluateCorpus({
    input: [],
    output: [...OUTPUT_CASES, { id: "already-chinese", source: OUTPUT_SKIPS[0] }],
    complete: (context) => answer(toChinese(messageText(context))),
    log: (line) => lines.push(line),
  });
  assert.deepEqual(counts, { PASS: OUTPUT_CASES.length, FAIL: 0, SKIP: 1 });
  assert.match(lines.join("\n"), /SKIP output already-chinese · 0 call/);
});

test("corpus output: entirely Chinese answers need no display translation", async () => {
  for (const text of OUTPUT_SKIPS) {
    assert.equal(needsTranslation(text, { output: true }), false, text);
    assert.deepEqual(await translateOutput(text, { config, complete: () => assert.fail(text) }), {
      status: "skipped",
      text,
    });
  }
});
