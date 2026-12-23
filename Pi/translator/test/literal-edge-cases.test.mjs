import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULTS, protectLiterals, translateOutput, translatePrompt } from "../shared/core.mjs";
import { createHistory } from "../shared/history.mjs";
import { needsTranslation, proseText, splitLiterals } from "../shared/literals.mjs";

const config = { ...DEFAULTS, outputEnabled: true };
const answer = (text) => ({ stopReason: "stop", content: [{ type: "text", text }] });

// English text that only names Chinese literals: no input translation, and the
// Chinese names do not suppress output translation. Bytes always come back.
for (const [name, text] of [
  ["fullwidth filename brackets", "Read ./报告（最终）.md and 资料/说明【终稿】.md."],
  ["apostrophe in Markdown destination", "Read [guide](./Alice's笔记)."],
  ["angle-bracket Markdown destination", 'Read [guide](<./资料/a(b.md> "中文标题").'],
]) {
  test(`literal edge preserves bytes and does not suppress English output: ${name}`, async () => {
    assert.equal(needsTranslation(text), false, proseText(text));
    assert.equal(needsTranslation(text, { output: true }), true, proseText(text));
    const protectedText = protectLiterals(text);
    assert.equal(protectedText.restore(protectedText.text), text);
    const result = await translateOutput(text, {
      config,
      complete: (context) => answer(context.messages[0].content[0].text.replace(/Read|Change|Run/u, "请")),
    });
    assert.equal(result.status, "translated", result.error);
    assert.equal(result.text, text.replace(/Read|Change|Run/u, "请"));
  });
}

// Quoted Chinese in English is prose for the preflight gates. The only model
// call may return it unchanged; there is no post-translation language review.
for (const [name, text] of [
  ["reference title on the next line", 'Read [guide][g].\n\n[g]: ./报告.md\n  "中文标题"'],
  ["a quoted Chinese UI string", "Change the dialog title to “确认删除？”."],
  ["a Chinese commit message argument", 'Run git commit -m "修复：登录页样式" and push.'],
]) {
  test(`quoted Chinese in English goes to the translator, which may keep it: ${name}`, async () => {
    assert.equal(needsTranslation(text), true, proseText(text));
    assert.equal(needsTranslation(text, { output: true }), true, proseText(text));
    let calls = 0;
    const result = await translatePrompt(text, {
      config,
      complete: (context) => {
        calls++;
        return answer(context.messages[0].content[0].text);
      },
    });
    assert.equal(result.status, "translated", result.error);
    assert.equal(result.text, text, "Kept quotes and every literal byte come back");
    assert.equal(calls, 1, "There is no language review or repair call");
  });
}

test("indented code holding Chinese is uncertain, so it goes to the translator", () => {
  for (const text of ["Read:\n\n        中文变量();", "Read:\n\n\t    中文变量();"]) {
    assert.deepEqual(
      splitLiterals(text).filter((part) => part.literal),
      [],
    );
    assert.equal(needsTranslation(text), true);
    assert.equal(needsTranslation(text, { output: true }), true, "English prose outside it makes the answer English");
  }
});

test("quoted instructions containing a resource remain prose, not one opaque path", () => {
  const zh = "“请阅读 ./报告.md，然后解释原因。”";
  const en = "“Read ./报告.md and explain.”";
  assert.equal(needsTranslation(zh), true);
  assert.equal(needsTranslation(en), false);
  assert.equal(needsTranslation(en, { output: true }), true);
  assert.match(proseText(zh), /请阅读/);
  assert.match(proseText(en), /and explain/);
  assert.deepEqual(
    protectLiterals(zh).state.literals.map(({ value }) => value),
    ["./报告.md"],
    "Only the bounded path is masked",
  );
});

for (const [text, values] of [
  ['"请阅读 中文说明.md"', ["中文说明.md"]],
  ['"Read README.md"', ["README.md"]],
  ['"Please inspect ./报告.md"', ["./报告.md"]],
  ["“请检查报告.md”", []],
  ["打开中文说明.md，把第二节翻译成英文", []],
  ["Read 第一章intro.md and explain.", []],
  ["请查看data_北京.csv", []],
  ["把LABEL=中文设好", []],
  ["Ping @李四麻烦今天合并一下", []],
  ["Support English/中文 input", []],
  ["Open src/组件/按钮 now", []],
  ['LABEL="请先检查"', []],
]) {
  test(`ambiguous names or quoted requests keep their prose visible: ${text}`, () => {
    assert.deepEqual(
      splitLiterals(text)
        .filter((part) => part.literal)
        .map((part) => part.text),
      values,
    );
    if (/\p{Script=Han}/u.test(text.replace(/中文说明\.md|\.\/报告\.md/gu, "")))
      assert.equal(needsTranslation(text), true);
    else assert.equal(needsTranslation(text, { output: true }), true);
  });
}

for (const path of [
  '"./资料/年度 报告.md"',
  "'C:\\资料\\年度 报告.md'",
  "“中文 文件.md”",
  "「资料/年度 报告.md」",
  "『./中文说明.md』",
  "《中文说明.md》",
]) {
  test(`quoted paths have explicit edges and skip both gates: ${path}`, async () => {
    assert.deepEqual(
      splitLiterals(path).map((part) => ({ text: part.text, literal: part.literal })),
      [{ text: path, literal: true }],
    );
    assert.equal(needsTranslation(path), false);
    assert.equal(needsTranslation(path, { output: true }), false);
    const untouched = new Proxy({}, { get: () => assert.fail("A quoted-path bypass read runtime state") });
    const options = {
      config: untouched,
      history: untouched,
      signal: untouched,
      onStart: () => assert.fail("A bypass started records"),
      complete: () => assert.fail("A bypass called a model"),
    };
    assert.deepEqual(await translatePrompt(path, options), { status: "skipped", text: path });
    assert.deepEqual(await translateOutput(path, options), { status: "skipped", text: path });
  });
}

test("bounded literals keep surrounding sentence punctuation and prose outside markers", () => {
  const text = "检查：中文说明.md，组件.ts:12:3；（用户表_v2）、LABEL=中文 和 @张三。";
  const values = ["中文说明.md", "组件.ts:12:3", "用户表_v2", "LABEL=中文", "@张三"];
  const protectedText = protectLiterals(text);
  assert.deepEqual(
    protectedText.state.literals.map(({ value }) => value),
    values,
  );
  assert.equal(proseText(text), "检查： ， ；（ ）、  和  。");
  assert.equal(protectedText.restore(protectedText.text), text);
  assert.equal(needsTranslation(text), true);
  assert.equal(needsTranslation(text, { output: true }), false);
});

for (const tag of ["code-example", "pre-config", "script-data", "style-guide", "code:example"]) {
  test(`ordinary custom HTML tag does not swallow prose: ${tag}`, () => {
    const text = `<${tag}>请检查</${tag}>\n然后解释。`;
    assert.equal(needsTranslation(text), true);
    assert.match(proseText(text), /请检查/);
    assert.match(proseText(text), /然后解释/);
    assert.deepEqual(protectLiterals(text).state.literals, [], "Neither tag is masked, and </tag> is not a path");
  });
}

test("self-closing code tags do not protect following prose", () => {
  assert.equal(needsTranslation('<code data-label="中文" />\n请解释。'), true);
});

test("a successful retranslation replaces an unsafe legacy cache entry", async () => {
  const history = createHistory();
  const original = "请检查 报告.md";
  history.put({ status: "translated", original, translated: "Inspect report.md", requestId: "legacy" });
  let calls = 0;
  for (let i = 0; i < 2; i++) {
    const result = await translatePrompt(original, {
      config,
      history,
      complete: (context) => {
        calls++;
        return answer(context.messages[0].content[0].text.replace("请检查", "Inspect"));
      },
    });
    assert.equal(result.status, "translated", result.error);
    assert.equal(result.text, "Inspect 报告.md");
    history.put({ status: "translated", original, translated: result.text });
  }
  assert.equal(calls, 1, "The second attempt must use the safe replacement, not retranslate again");
});
