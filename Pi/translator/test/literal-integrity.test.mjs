import assert from "node:assert/strict";
import test from "node:test";
import { canReuseTranslation, translateOutput, translatePrompt } from "../shared/core.mjs";
import { needsTranslation } from "../shared/literals.mjs";
import { answer, config, markersIn, messageText } from "./fixtures/literal-translation.mjs";

// One English prose word outside literals makes an answer mixed: it is shown in
// Chinese too, and the translator keeps the Chinese it already has.
for (const [name, text] of [
  ["mixed Chinese and English", "已经完成 API checks。"],
  ["one prose Han character", "English with one 中 and 中文说明.md"],
  ["supplementary prose Han", "Han extension: \u{20000} and `English code`"],
  ["visible HTML body", 'Read <span title="中文属性">中文正文</span> now.'],
  ["Markdown link label", "Read [中文标签](./资料/说明.md) now."],
  ["Markdown reference label", "Read [说明][手册].\n\n[手册]: ./资料/说明.md"],
  ["footnote body", "Explanation[^备注].\n\n[^备注]: 中文注释 with API terms."],
  [
    "Chinese table cells in an English answer",
    "| Board | Folder |\n| --- | --- |\n| 用户与需求 | `01-需求与反馈` |\nEach board owns one folder.",
  ],
  ["English words joined by slashes", "请运行 clone/fork/download 之一。"],
  ["an English word after a lone slash", "改一下项目/docs 再说。"],
  ["underscore emphasis", "这一步 _really_ 重要。"],
  ["uppercase instruction, not an acronym", "检查/tmp/test 目录里的 .gitignore，DO NOT MERGE 这个分支。"],
]) {
  test(`mixed answers are translated for display: ${name}`, async () => {
    let calls = 0,
      starts = 0;
    assert.equal(needsTranslation(text, { output: true }), true, text);
    const result = await translateOutput(text, {
      config,
      onStart: () => {
        starts++;
      },
      complete: (context) => {
        calls++;
        return answer(messageText(context));
      },
    });
    assert.equal(result.status, "translated", result.error);
    assert.equal(result.text, text, "Literals come back exactly");
    assert.equal(calls, 1);
    assert.equal(starts, 1);
  });
}

// Entirely Chinese once literals, links, paths and identifiers are set aside.
for (const [name, text] of [
  ["Chinese prose", "已经完成。"],
  ["Chinese with code and a Chinese path", "已读取 `src/组件.ts` 和 ./资料/说明.md。"],
  ["Chinese with acronyms, a camelCase name and a mention", "已合并 PR #3，TaskList 的分工由 @example 确认。"],
  [
    "Chinese with an ASCII path, a dotted name and a version",
    "用 Node.js 运行 scripts/check-repository.py，版本是 v0.6.3。",
  ],
  ["Chinese with a link glued on both sides", "请阅读https://example.com/docs，然后总结"],
  ["Chinese with a wikilink and a fence", "见 [[项目/Sample/README]]：\n```js\nrun()\n```"],
  [
    "Chinese with a dotfile, technical acronyms and a path glued after Chinese",
    "检查/tmp/test 目录里的 .gitignore，保留 CLI 和 API。",
  ],
]) {
  test(`entirely Chinese answers skip output translation unchanged: ${name}`, async () => {
    let calls = 0,
      starts = 0;
    assert.equal(needsTranslation(text, { output: true }), false, text);
    const result = await translateOutput(text, {
      config,
      onStart: () => {
        starts++;
      },
      complete: () => {
        calls++;
        return answer("不应调用。");
      },
    });
    assert.deepEqual(result, { status: "skipped", text });
    assert.equal(calls, 0);
    assert.equal(starts, 0);
  });
}

// Two whitelisted literals in each direction; every mutation of their markers
// must fail closed immediately, without a review or repair call.
const mutationSources = {
  input: "请检查 `中文说明.md` 和 ~/backup/data.json。",
  output: "Inspect `中文说明.md` and ~/backup/data.json.",
};
const markerPrefix = (token) => token.replace(/\d+__$/u, "");
const mutations = [
  ["missing marker", ([, second]) => second],
  ["all markers omitted", () => "manual.md"],
  ["duplicated marker", ([first, second]) => `${first} ${second} ${first}`],
  ["one marker substituted for another", ([first]) => `${first} ${first}`],
  ["literal renamed instead of a marker", ([, second]) => `manual.md ${second}`],
  ["marker prefix changed", ([first, second]) => `${first.replace("__PT_", "__BROKEN_")} ${second}`],
  // The fixed part, since the random hex may hold only digits, which have no case.
  ["marker case changed", ([first, second]) => `${first.replace("__PT_", "__pt_")} ${second}`],
  ["marker truncated", ([first, second]) => `${first.slice(0, -1)} ${second}`],
  ["marker index changed", ([first, second]) => `${first.replace(/_\d+__$/u, "_99999__")} ${second}`],
  ["zero-width character inserted", ([first, second]) => `${first.slice(0, 6)}\u200b${first.slice(6)} ${second}`],
  ["newline inserted", ([first, second]) => `${first.slice(0, 8)}\n${first.slice(8)} ${second}`],
  ["Markdown-escaped marker", ([first, second]) => `${first.replaceAll("_", "\\_")} ${second}`],
  ["URL-encoded marker", ([first, second]) => `${first.replaceAll("_", "%5F")} ${second}`],
  [
    "foreign request marker",
    ([first, second]) => {
      const foreign = first.replace(/^(__PT_)([a-f\d])/u, (_, prefix, digit) => prefix + (digit === "a" ? "b" : "a"));
      return `${foreign} ${second}`;
    },
  ],
  ["extra fabricated marker", ([first, second]) => `${first} ${second} ${markerPrefix(first)}99999__`],
  ["unrecognized marker fragment", ([first, second]) => `${first} ${second} ${markerPrefix(first)}broken__`],
];

for (const [direction, translate] of [
  ["input", translatePrompt],
  ["output", translateOutput],
]) {
  for (const [name, mutate] of mutations) {
    test(`${direction} rejects literal mutation after one call: ${name}`, async () => {
      let calls = 0;
      const result = await translate(mutationSources[direction], {
        config,
        complete: (context) => {
          calls++;
          const markers = markersIn(messageText(context));
          assert.equal(markers.length, 2);
          const changed = mutate(markers);
          return answer(direction === "input" ? `Please inspect ${changed}.` : `请检查 ${changed}。`);
        },
      });
      assert.equal(calls, 1, "Broken placeholders fail immediately; there is no repair call");
      assert.equal(result.status, "failed");
      assert.equal(Object.hasOwn(result, "text"), false, "A corrupted translation must not be submit-able");
      assert.match(result.error, /protected literal|translation marker/iu);
    });
  }

  test(`${direction} rejects duplicate markers for identical literal values`, async () => {
    const original =
      direction === "input" ? "请比较 `中文说明.md` 和 `中文说明.md`" : "Compare `中文说明.md` and `中文说明.md`";
    let calls = 0;
    const result = await translate(original, {
      config,
      complete: (context) => {
        calls++;
        const markers = markersIn(messageText(context));
        assert.equal(markers.length, 2);
        assert.notEqual(markers[0], markers[1]);
        return answer(
          direction === "input" ? `Compare ${markers[0]} and ${markers[0]}.` : `比较 ${markers[0]} 和 ${markers[0]}。`,
        );
      },
    });
    assert.equal(result.status, "failed");
    assert.equal(Object.hasOwn(result, "text"), false);
    assert.match(result.error, /protected literal/iu);
    assert.equal(calls, 1);
  });
}

test("residual Chinese is accepted after one input call without semantic review", async () => {
  const source = "请阅读https://claude.dev/blog/getting-started-with-claude-code-mods/，然后告诉我mods的工作原理";
  const contexts = [];
  const result = await translatePrompt(source, {
    config,
    complete: (context) => {
      contexts.push(context);
      const [url] = markersIn(messageText(context));
      return answer(`请阅读${url}, then tell me how mods work.`);
    },
  });
  assert.equal(result.status, "translated", result.error);
  assert.equal(
    result.text,
    "请阅读https://claude.dev/blog/getting-started-with-claude-code-mods/, then tell me how mods work.",
  );
  assert.equal(Object.hasOwn(result, "repaired"), false);
  assert.equal(contexts.length, 1);
  assert.equal(messageText(contexts[0]).includes("https://claude.dev"), false, "The only request sees masked text");
});

test("an echoed input is accepted when completion and placeholders are intact", async () => {
  let calls = 0;
  const result = await translatePrompt("请阅读 ~/notes/a.md，然后总结", {
    config,
    complete: (context) => {
      calls++;
      return answer(messageText(context));
    },
  });
  assert.equal(calls, 1);
  assert.equal(result.status, "translated", result.error);
  assert.equal(result.text, "请阅读 ~/notes/a.md，然后总结");
});

test("input may move inline literals for English word order, but not code blocks", async () => {
  const inline = await translatePrompt("在 ~/app/a.ts 里调用 `run()`", {
    config,
    complete: (context) => {
      const [path, code] = markersIn(messageText(context));
      return answer(`Call ${code} in ${path}.`);
    },
  });
  assert.equal(inline.status, "translated", inline.error);
  assert.equal(inline.text, "Call `run()` in ~/app/a.ts.");

  let calls = 0;
  const blocks = await translatePrompt("先看：\n```js\na()\n```\n再看：\n```js\nb()\n```", {
    config,
    complete: (context) => {
      calls++;
      const [first, second] = markersIn(messageText(context));
      return answer(`First:\n${second}\nThen:\n${first}`);
    },
  });
  assert.equal(calls, 1);
  assert.equal(blocks.status, "failed");
  assert.match(blocks.error, /reordered protected code blocks/u);
});

test("output may reorder markers for natural Chinese word order without changing either literal", async () => {
  const result = await translateOutput(mutationSources.output, {
    config,
    complete: (context) => {
      const [first, second] = markersIn(messageText(context));
      return answer(`先检查 ${second}，再检查 ${first}。`);
    },
  });
  assert.equal(result.status, "translated", result.error);
  assert.equal(result.text, "先检查 ~/backup/data.json，再检查 `中文说明.md`。");
});

test("output without Han prose is accepted after one call with exact literals", async () => {
  let calls = 0;
  const result = await translateOutput(mutationSources.output, {
    config,
    complete: (context) => {
      calls++;
      return answer(messageText(context));
    },
  });
  assert.equal(calls, 1);
  assert.equal(result.status, "translated", result.error);
  assert.equal(result.text, mutationSources.output);
  assert.equal(Object.hasOwn(result, "repaired"), false);
});

test("plain OK output still makes exactly one translation call, even if it returns no Han", async () => {
  let calls = 0;
  const result = await translateOutput("OK", {
    config,
    complete: (context) => {
      calls++;
      assert.equal(messageText(context), "OK");
      return answer("OK");
    },
  });
  assert.equal(calls, 1);
  assert.equal(result.status, "translated", result.error);
  assert.equal(result.text, "OK");
});

const cacheOriginal = "请阅读 中文说明.md 并检查 ./资料/设置.json。";
const cacheCorrect = "Read 中文说明.md and inspect ./资料/设置.json.";
const cacheLegacy = "Read manual.md and inspect ./documents/settings.json.";

test("cache validation checks source literal counts, not the returned language", () => {
  assert.equal(canReuseTranslation(cacheOriginal, cacheCorrect), true);
  assert.equal(
    canReuseTranslation(cacheOriginal, "Inspect ./资料/设置.json and read 中文说明.md."),
    true,
    "Order may change",
  );
  assert.equal(canReuseTranslation("请检查 中文说明.md", "Inspect 中文说明.md"), true);
  assert.equal(canReuseTranslation("请检查 ./资料/归档", "Inspect ./资料/归档"), true);
  assert.equal(canReuseTranslation("请解释", "Please explain"), true);
  assert.equal(canReuseTranslation("请解释", "完全没有翻译"), true);
  assert.equal(
    canReuseTranslation("请解释", "新中文文件.md 与 新的说明"),
    true,
    "Do not rescan returned text semantically",
  );
  assert.equal(canReuseTranslation(cacheOriginal, "请阅读 中文说明.md and inspect ./资料/设置.json."), true);
  for (const translated of [
    cacheLegacy,
    "Read manual.md and inspect ./资料/设置.json.",
    "Read 中文说明.md and inspect ./documents/设置.json.",
    "Read 中文说明.md.",
    "Read 中文说明.md and inspect ./资料/设置.json and 中文说明.md.",
    "",
    "  \r\n",
    null,
    undefined,
    123,
    [],
    {},
  ])
    assert.equal(canReuseTranslation(cacheOriginal, translated), false, JSON.stringify(translated));
});

test("cache reuse requires every occurrence of bounded source names without reviewing prose", () => {
  const source = "请检查 README.md、LABEL=中文、@张三，然后再检查 README.md";
  const retained = "仍然是中文 README.md LABEL=中文 @张三 README.md";
  assert.equal(canReuseTranslation(source, retained), true);
  for (const translated of [
    retained.replace("README.md ", ""),
    `${retained} README.md`,
    retained.replace("LABEL=中文", "LABEL=English"),
    retained.replace("@张三", "@someone"),
  ])
    assert.equal(canReuseTranslation(source, translated), false, translated);
});

test("cache validation compares literal bytes, not normalized Unicode or path separators", () => {
  assert.equal(canReuseTranslation("请检查 配置-e\u0301.json", "Inspect 配置-e\u0301.json"), true);
  assert.equal(canReuseTranslation("请检查 配置-e\u0301.json", "Inspect 配置-é.json"), false);
  assert.equal(canReuseTranslation(String.raw`请检查 C:\资料\说明.md`, String.raw`Inspect C:\资料\说明.md`), true);
  assert.equal(canReuseTranslation(String.raw`请检查 C:\资料\说明.md`, "Inspect C:/资料/说明.md"), false);
});

test("an unversioned stale cache entry falls through to a fresh translation", async () => {
  let reads = 0,
    calls = 0;
  const result = await translatePrompt(cacheOriginal, {
    config: { ...config, cacheEnabled: true },
    history: {
      get: (text) => {
        reads++;
        assert.equal(text, cacheOriginal);
        return { translated: cacheLegacy, requestId: "legacy" };
      },
    },
    complete: (context) => {
      calls++;
      const masked = messageText(context);
      return answer(masked.replace("请阅读", "Read").replace("并检查", "and inspect").replace("。", "."));
    },
  });
  assert.equal(reads, 1);
  assert.equal(calls, 1);
  assert.equal(result.status, "translated", result.error);
  assert.equal(result.text, cacheCorrect);
  assert.notEqual(result.reused, true);
});

test("an unversioned cache entry retaining exact literals avoids completion", async () => {
  let reads = 0,
    calls = 0;
  const result = await translatePrompt(cacheOriginal, {
    config: { ...config, cacheEnabled: true },
    history: {
      get: (text) => {
        reads++;
        assert.equal(text, cacheOriginal);
        return { translated: cacheCorrect, requestId: "retained-path" };
      },
    },
    complete: () => {
      calls++;
      return answer("A cache miss.");
    },
  });
  assert.equal(reads, 1);
  assert.equal(calls, 0);
  assert.equal(result.status, "translated", result.error);
  assert.equal(result.text, cacheCorrect);
  assert.equal(result.reused, true);
  assert.equal(result.cachedFrom, "retained-path");
});

test("failed retranslation never falls back to a stale renamed-file cache entry", async () => {
  let calls = 0;
  const result = await translatePrompt(cacheOriginal, {
    config: { ...config, cacheEnabled: true },
    history: { get: () => ({ translated: cacheLegacy, requestId: "legacy" }) },
    complete: () => {
      calls++;
      throw new Error("Local completion unavailable");
    },
  });
  assert.equal(calls, 1, "Failures do not trigger any repair call");
  assert.equal(result.status, "failed");
  assert.equal(Object.hasOwn(result, "text"), false);
  assert.match(result.error, /Local completion unavailable/u);
});
