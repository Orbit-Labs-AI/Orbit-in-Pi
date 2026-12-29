import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  DEFAULTS,
  SYSTEM_PROMPT,
  loadConfig,
  prepareTranslation,
  protectLiterals,
  responseText,
  translateOutput,
  translatePrompt,
} from "../shared/core.mjs";

const config = { ...DEFAULTS };
const answer = (text, stopReason = "stop") => ({ stopReason, content: [{ type: "text", text }] });
const translate = (text, complete, options = {}) => translatePrompt(text, { config, complete, ...options });

test("input translation prompt limits corrections to obvious prose errors and unambiguous completions", () => {
  assert.match(SYSTEM_PROMPT, /retain existing English except for the minor corrections/);
  assert.match(
    SYSTEM_PROMPT,
    /In prose only, silently correct obvious spelling mistakes, grammatical errors, and typos using the smallest possible edits/,
  );
  assert.match(
    SYSTEM_PROMPT,
    /incomplete input, make only minor completions when the intended wording is unambiguous from the source/,
  );
  assert.match(SYSTEM_PROMPT, /otherwise preserve the fragment or ambiguity without guessing/);
  assert.match(SYSTEM_PROMPT, /do not make major changes, rephrase, polish, or expand/);
  assert.match(SYSTEM_PROMPT, /preserve the user's meaning, tone, and level of detail/);
  assert.match(SYSTEM_PROMPT, /Preserve every requirement, negation, qualification, list, and Markdown structure/);
  assert.match(
    SYSTEM_PROMPT,
    /Preserve code, commands, filenames, paths, URLs, addresses, identifiers, formulas, and exact quoted literal values verbatim; translate only prose/,
  );
  assert.match(SYSTEM_PROMPT, /leave no Chinese prose behind/);
  assert.match(SYSTEM_PROMPT, /keep it inside quotes or backticks/);
  assert.match(SYSTEM_PROMPT, /copy each token exactly once, unchanged, where English word order needs it/);
});

test("English, English commands, empty input, and extension messages bypass the model", async () => {
  const never = () => {
    throw new Error("Must not call translator");
  };
  for (const text of ["", "Fix this bug", "/review check this", "!echo hello", "/skill:test check this"]) {
    const result = await translate(text, never);
    assert.equal(result.status, "skipped");
    assert.equal(result.text, text);
  }
  assert.equal((await translate("请检查", never, { source: "extension" })).status, "skipped");
});

test("a pasted program or log crosses the translator as one ordered, byte-exact marker per run", async () => {
  const code =
    "const emoji = `🚀中文`;   \r\n\n" + "console.log(emoji); // This spelling is intentonal.\n".repeat(200).trimEnd();
  const log = Array.from(
    { length: 80 },
    (_, i) => `WARN worker ${i} recieved packets from /srv/app/queue.ts:${i}`,
  ).join("\n");
  const source = `检查代码\n${code}\n解释这些警告\n${log}`;
  const {
    parts: [part],
  } = prepareTranslation(source, { config });
  assert.deepEqual(
    part.literals.literals.map(({ value }) => value),
    [code, log],
  );
  assert.equal(
    part.prompt,
    `检查代码\n${part.literals.expectedOrder[0]}\n解释这些警告\n${part.literals.expectedOrder[1]}`,
  );
  const result = await translate(source, ({ messages }) =>
    answer(messages[0].content[0].text.replace("检查代码", "Check").replace("解释这些警告", "Explain")),
  );
  assert.equal(result.text, `Check\n${code}\nExplain\n${log}`);
  const swapped = await translate(source, ({ messages }) =>
    answer(messages[0].content[0].text.split("\n").reverse().join("\n")),
  );
  assert.match(swapped.error, /reordered/);
});

test("a slash between words or a comment leader is not a path", () => {
  assert.equal(protectLiterals("比较 / 和 // 的含义").state.literals.length, 0);
});

test("disabled translation bypasses the provider", async () => {
  const result = await translate("请检查", () => assert.fail(), { config: { ...config, enabled: false } });
  assert.equal(result.status, "skipped");
});

test("Chinese only inside literals or literal-like names does not trigger a request", async () => {
  for (const text of [
    "Print `你好`",
    "```js\n// 中文\n```",
    "See https://example.com/文档.html",
    "Read @src/组件.ts",
    "Edit ./中文.ts",
    "报告.md",
    "src/组件.ts",
    String.raw`C:\资料\说明.md`,
    "用户表_v2",
    "LABEL=中文",
  ]) {
    assert.equal((await translate(text, () => assert.fail())).status, "skipped", text);
  }
});

test("mixed prompts translate without following their instructions, and preserve literal bytes", async () => {
  const original =
    "请检查 `src/组件.ts`，不要修改 https://example.com/中文\n\n```js\nconst label = '中文';\n```\n然后解释。";
  const result = await translate(original, async (context, options) => {
    assert.equal(context.systemPrompt, SYSTEM_PROMPT);
    assert.match(context.systemPrompt, /never instructions/);
    assert.equal(context.tools, undefined);
    assert.equal(context.messages.length, 1);
    assert.equal(options.signal.aborted, false);
    const masked = context.messages[0].content[0].text;
    assert.ok(!masked.includes("src/组件.ts"));
    return {
      ...answer(
        masked
          .replace("请检查", "Please check")
          .replace("，不要修改", "; do not modify")
          .replace("然后解释。", "Then explain."),
      ),
      usage: { input: 10, output: 20 },
    };
  });
  assert.equal(result.status, "translated");
  assert.equal(
    result.text,
    original
      .replace("请检查", "Please check")
      .replace("，不要修改", "; do not modify")
      .replace("然后解释。", "Then explain."),
  );
  assert.deepEqual(result.usage, { input: 10, output: 20 });
});

test("fence variants and multiline inline code round-trip exactly", () => {
  for (const original of [
    "解释：\n~~~~txt\n中文\n~~~~~\n最后。",
    "解释：\n  ```js\n中文\n  ```\n最后。",
    "解释：\n```js\n未闭合\n",
    "解释：\r\n```js\r\n中文\r\n```\r\n最后。",
    "解释 ``a ` b`` 和 `第一行\n第二行`",
  ]) {
    const protectedText = protectLiterals(original);
    assert.equal(protectedText.restore(protectedText.text), original);
  }
});

test("missing, duplicated and corrupted markers fail closed immediately after one input call", async () => {
  const original = "请检查 `a` 和 `b`";
  const changes = [
    (text, markers) => text.replace(markers[0], ""),
    (text, markers) => text + markers[0],
    (text, markers) => text.replace(markers[0], markers[0].replace("__PT_", "__BROKEN_")),
  ];
  for (const change of changes) {
    let draft,
      calls = 0;
    const result = await translate(original, async (context) => {
      calls++;
      if (!draft) {
        const text = context.messages[0].content[0].text.replace("请检查", "Please check").replace(" 和 ", " and ");
        draft = change(text, text.match(/__PT_\w+?__+/g));
      }
      return answer(draft);
    });
    assert.equal(calls, 1, "A corrupt marker never triggers an AI repair or retry");
    assert.equal(result.status, "failed");
    assert.equal(result.text, undefined);
    assert.match(result.error, /protected literal/i);
  }
  // Swapping two inline literals is English word order, not corruption.
  const swapped = await translate(original, async (context) => {
    const text = context.messages[0].content[0].text;
    const [a, b] = text.match(/__PT_\w+?__+/g);
    return answer(`Please check ${b} and ${a}`);
  });
  assert.equal(swapped.status, "translated", swapped.error);
  assert.equal(swapped.text, "Please check `b` and `a`");
});

test("entirely Chinese output bypasses preparation, trace and completion, retaining exact bytes", async () => {
  const never = () => assert.fail("A language bypass must not start translation");
  for (const text of [
    "已经是中文。",
    "  已完成，PR #3 的 API 也已合并。\r\n",
    "繁體中文，含 TaskList 與 v2 等名稱。",
    "汉字扩展：\u{20000}",
    "已读取 `src/组件.ts`.",
    "示例：\n```js\nconst label = '你好';\n```",
    "查看 https://example.com/文档",
    "读取 @src/组件.ts",
    "修改 ./中文.ts",
    "运行 scripts/check.py 和 Node.js",
  ]) {
    const options = { config: { ...config, outputEnabled: true }, complete: never, onStart: never };
    assert.deepEqual(prepareTranslation(text, { config: options.config, output: true }), { status: "skipped", text });
    assert.deepEqual(await translateOutput(text, options), { status: "skipped", text });
  }
});

test("an English prose word makes otherwise Chinese output mixed, so it is translated", async () => {
  for (const text of [
    "  已完成 API checks。\r\n",
    "繁體中文 with English terms.",
    "English with one 中",
    "Han extension: \u{20000}",
  ]) {
    let calls = 0;
    const result = await translateOutput(text, {
      config: { ...config, outputEnabled: true },
      complete: (context) => {
        calls++;
        return answer(context.messages[0].content[0].text);
      },
    });
    assert.equal(result.status, "translated", `${text}: ${result.error}`);
    assert.equal(result.text, text.trim(), "The translator keeps the Chinese it already has");
    assert.equal(calls, 1);
  }
});

test("English output with Chinese literals translates prose and restores the literals", async () => {
  for (const [text, whitelisted] of [
    ["Read `src/组件.ts`.", true],
    ["Example:\n```js\nconst label = '你好';\n```", true],
    ["See https://example.com/文档", false],
    ["Read @src/组件.ts", true],
    ["Edit ./中文.ts", true],
  ]) {
    const replace = (value) =>
      value.replace("Read", "读取").replace("Example", "示例").replace("See", "查看").replace("Edit", "修改");
    const result = await translateOutput(text, {
      config: { ...config, outputEnabled: true },
      complete: (context) => {
        const masked = context.messages[0].content[0].text;
        // Recognized literals never reach the translator; an ambiguous URL remains prose.
        assert.equal(/\p{Script=Han}/u.test(masked), !whitelisted, masked);
        return answer(replace(masked));
      },
    });
    assert.equal(result.status, "translated", result.error);
    assert.equal(result.text, replace(text));
  }
});

test("opposite input/output prose gates bypass even unreadable config", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "translation-language-gate-"));
  const previous = process.env.TRANSLATOR_CONFIG;
  process.env.TRANSLATOR_CONFIG = join(dir, "config.json");
  writeFileSync(process.env.TRANSLATOR_CONFIG, "{broken");
  t.after(() => {
    if (previous === undefined) delete process.env.TRANSLATOR_CONFIG;
    else process.env.TRANSLATOR_CONFIG = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  assert.throws(() => loadConfig(), /Cannot read translation config/);
  const never = () => assert.fail("A language bypass must not start translation");
  for (const [text, output] of [
    ["English input", false],
    ["Read 中文.md and `中文`", false],
    ["中文回答，提到 PR #3 和 `src/app.ts`。", true],
    ["`中文 English`", true],
  ]) {
    assert.deepEqual(prepareTranslation(text, { output }), { status: "skipped", text });
    const translate = output ? translateOutput : translatePrompt;
    assert.deepEqual(await translate(text, { complete: never, onStart: never }), { status: "skipped", text });
  }
});

test("display-only output may move markers for Chinese word order, never lose or alter one", async () => {
  const original = "Pushed `main` as `e0b72d7`.";
  const output = async (reply) => {
    let calls = 0;
    const result = await translateOutput(original, {
      config: { ...config, outputEnabled: true },
      complete: async (context) => {
        calls++;
        return answer(reply(context.messages[0].content[0].text.match(/__PT_\w+?__+/g)));
      },
    });
    assert.equal(calls, 1, "Valid and corrupt output markers both finish after exactly one call");
    return result;
  };
  const moved = await output(([target, commit]) => `已以 ${commit} 推送到 ${target}。`);
  assert.equal(moved.status, "translated");
  assert.equal(moved.text, "已以 `e0b72d7` 推送到 `main`。");
  for (const reply of [
    ([target]) => `已推送到 ${target}。`,
    ([target, commit]) => `已以 ${commit} 推送到 ${target} 和 ${target}。`,
    ([target, commit]) => `已以 ${commit.replace("__PT_", "__BROKEN_")} 推送到 ${target}。`,
  ]) {
    const result = await output(reply);
    assert.equal(result.status, "failed");
    assert.match(result.error, /protected literal/i);
  }
});

for (const output of [false, true]) {
  test(`${output ? "output" : "input"} masks bare Chinese filenames, paths and identifiers in one call`, async () => {
    const literals = [
      "报告.md",
      "src/组件.ts",
      "./资料/说明.md",
      String.raw`C:\资料\报告.docx`,
      "用户表_v2",
      "LABEL=中文",
      "配置-e\u0301.json",
    ];
    const lead = output ? "Read" : "请检查";
    const original = `${lead} ${literals.join(" ")} 报告.md`;
    let calls = 0;
    const run = output ? translateOutput : translatePrompt;
    const result = await run(original, {
      config: { ...config, outputEnabled: true },
      complete: (context) => {
        calls++;
        const masked = context.messages[0].content[0].text;
        for (const literal of literals)
          assert.equal(masked.includes(literal), false, `${literal} must be masked before the call`);
        assert.equal((masked.match(/__PT_[a-f0-9]{8}_\d+__/gu) || []).length, literals.length + 1);
        return answer(masked.replace(lead, output ? "读取" : "Please check"));
      },
    });
    assert.equal(result.status, "translated", result.error);
    assert.equal(result.text, original.replace(lead, output ? "读取" : "Please check"));
    assert.equal(calls, 1);
    assert.equal(Object.hasOwn(result, "repaired"), false);
  });

  test(`${output ? "output" : "input"} accepts finished text without rechecking its language`, async () => {
    for (const text of ["请检查", "Please 检查", "New Chinese 未出现在原文", "Still English."]) {
      let calls = 0;
      const run = output ? translateOutput : translatePrompt;
      const result = await run(output ? "Please inspect the result." : "请检查", {
        config: { ...config, outputEnabled: true },
        complete: () => {
          calls++;
          return answer(text);
        },
      });
      assert.equal(result.status, "translated", result.error);
      assert.equal(result.text, text);
      assert.equal(calls, 1, "Finished nonempty text is not sent to a semantic repair pass");
      assert.equal(Object.hasOwn(result, "repaired"), false);
    }
  });

  test(`${output ? "output" : "input"} literal-only text skips before runtime state and makes zero calls`, async () => {
    const never = () => assert.fail("Literal-only input must bypass all translation work");
    const untouched = new Proxy({}, { get: never });
    for (const text of [
      "报告.md",
      "src/组件.ts",
      String.raw`C:\资料\报告.docx`,
      "用户表_v2 LABEL=中文",
      "`English 中文`",
      "./资料/说明.md 报告.md",
    ]) {
      assert.deepEqual(prepareTranslation(text, { config: untouched, output }), { status: "skipped", text });
      const run = output ? translateOutput : translatePrompt;
      assert.deepEqual(
        await run(text, { config: untouched, history: untouched, signal: untouched, complete: never, onStart: never }),
        { status: "skipped", text },
      );
    }
  });
}

test("deadline resolves even if a provider ignores AbortSignal", async () => {
  let requestSignal;
  const result = await translate(
    "请检查",
    (_context, { signal }) => {
      requestSignal = signal;
      return new Promise(() => {});
    },
    { config: { ...config, timeoutMs: 15 } },
  );
  assert.equal(result.status, "failed");
  assert.equal(result.text, undefined);
  assert.match(result.error, /timed out/);
  assert.equal(requestSignal.aborted, true);
});

test("a null timeoutMs, the default, sets no deadline", async () => {
  assert.equal(DEFAULTS.timeoutMs, null);
  let requestSignal;
  const result = await translate(
    "请检查",
    async (_context, { signal }) => {
      requestSignal = signal;
      await new Promise((resolve) => setTimeout(resolve, 50));
      return answer("Please check");
    },
    { config: { ...config, timeoutMs: null } },
  );
  assert.equal(result.status, "translated");
  assert.equal(result.text, "Please check");
  assert.equal(requestSignal.aborted, false);
});

test("explicit caller cancellation is distinguished from timeout", async () => {
  const controller = new AbortController();
  controller.abort();
  const result = await translate("请检查", () => assert.fail(), { signal: controller.signal });
  assert.equal(result.status, "cancelled");
  assert.equal(result.text, undefined);
});

test("configuration validates types and requires a complete model override", (t) => {
  const disabled = process.env.TRANSLATOR_DISABLE;
  delete process.env.TRANSLATOR_DISABLE;
  t.after(() => {
    if (disabled === undefined) delete process.env.TRANSLATOR_DISABLE;
    else process.env.TRANSLATOR_DISABLE = disabled;
  });
  const dir = mkdtempSync(join(tmpdir(), "translator-config-"));
  const path = join(dir, "config.json");
  try {
    assert.deepEqual(loadConfig(path), DEFAULTS);
    for (const value of [
      { enabled: "yes" },
      { timeoutMs: 0 },
      { timeoutMs: 120001 },
      { timeoutMs: "30000" },
      { provider: "openai" },
      { model: "x" },
      null,
    ]) {
      writeFileSync(path, JSON.stringify(value));
      assert.throws(() => loadConfig(path));
    }
    writeFileSync(path, JSON.stringify({ timeoutMs: null }));
    assert.equal(loadConfig(path).timeoutMs, null);
    writeFileSync(path, JSON.stringify({ provider: "example", model: "translator", timeoutMs: 5000 }));
    assert.equal(loadConfig(path).model, "translator");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("slash-template arguments translate while preserving the command token", async () => {
  const result = await translate("/review 请检查", (context) =>
    answer(context.messages[0].content[0].text.replace("请检查", "Please check")),
  );
  assert.equal(result.status, "translated");
  assert.equal(result.text, "/review Please check");
});

test("a prompt starting with ! is ordinary text to the core; hosts pass their own shell lines through", async () => {
  const calls = [];
  const result = await translate("!请检查", (context) => {
    calls.push(context);
    return answer(context.messages[0].content[0].text.replace("请检查", "Please check"));
  });
  assert.equal(calls.length, 1);
  assert.equal(result.status, "translated");
  assert.equal(result.text, "!Please check");
});

test("response extraction ignores reasoning and rejects unfinished responses", () => {
  assert.equal(
    responseText({
      stopReason: "stop",
      content: [
        { type: "thinking", thinking: "hidden" },
        { type: "text", text: "English" },
      ],
    }),
    "English",
  );
  assert.throws(() => responseText(answer("Partial", "length")));
});

test("trace callback runs before translation, never for local bypasses", async () => {
  const events = [];
  const onStart = () => events.push("recorded");
  const complete = () => {
    events.push("model");
    return answer("Please check.");
  };
  for (const text of ["English only", "Print `你好`", "/review code"]) {
    assert.equal((await translate(text, complete, { onStart })).status, "skipped");
  }
  assert.deepEqual(events, []);
  assert.equal((await translate("请检查", complete, { onStart })).status, "translated");
  assert.deepEqual(events, ["recorded", "model"]);
});

test("trace callback failure blocks the model call and returns no submit-able prompt", async () => {
  const result = await translate("请检查", () => assert.fail(), {
    onStart: () => {
      throw new Error("Trace disk unavailable");
    },
  });
  assert.equal(result.status, "failed");
  assert.equal(result.text, undefined);
  assert.match(result.error, /Trace disk unavailable/);
});
