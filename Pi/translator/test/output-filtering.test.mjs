import assert from "node:assert/strict";
import test from "node:test";
import { needsTranslation as claudeGate } from "../claude-code/hooks/literals.js";
import {
  DEFAULTS,
  askedParts,
  finishTranslation,
  prepareTranslation,
  protectLiterals,
  translateOutput,
} from "../shared/core.mjs";
import { needsTranslation, outputSegments, proseText, splitLiterals } from "../shared/literals.mjs";

const config = { ...DEFAULTS, outputEnabled: true, appendLanguageInstruction: true };
const chinese = "已经完成实现和验证，所有原始内容保持不变。接下来可以直接查看结果，无需再次翻译这些说明。".repeat(4);
const reply = (text) => ({ stopReason: "stop", content: [{ type: "text", text }] });
const never = () => assert.fail("An already-Chinese answer must not start a translation");

for (const lead of ["Done.", "I have checked the implementation.", "## Summary", "Thanks. Here is the result."]) {
  for (const separator of lead.endsWith(".") ? ["\n\n", "\r\n", " "] : ["\n\n", "\r\n"])
    test(`brief English lead is not a reason to retranslate Chinese: ${lead} ${JSON.stringify(separator)}`, async () => {
      const text = `${lead}${separator}${chinese}\n路径：src/app.ts；已更新README.md文件和API说明。`;
      assert.equal(needsTranslation(text, { output: true }), false);
      assert.equal(claudeGate(text, { output: true }), false);
      assert.deepEqual(await translateOutput(text, { complete: never, onStart: never }), { status: "skipped", text });
      assert.equal(
        outputSegments(text)
          .map((part) => part.text)
          .join(""),
        text,
      );
    });
}

for (const text of [
  "已保存README.md文件，请查看src/app.ts中的更新。",
  "已保存到/tmp/project/src/index.ts并更新文档。",
  "配置：docs/config.json，接口：src/api.ts。",
  "已更新 Sample 的文档，使用 Markdown 并保留 PR 编号。",
  "链接https://example.test/docs然后查看结果。",
  "已保存到C:\\work\\report.md并完成校验。",
])
  test(`output literals are masked even next to Chinese: ${text}`, () => {
    assert.equal(needsTranslation(text, { output: true }), false);
    assert.equal(claudeGate(text, { output: true }), false);
    assert.equal(needsTranslation(text), true, "Input still sees all ambiguous Chinese instructions");
    const masked = protectLiterals(`${text}\nPlease review the result.`, { output: true });
    assert.equal(masked.text.includes(text), false, "Already-Chinese text is protected, not sent again");
    assert.equal(masked.restore(masked.text), `${text}\nPlease review the result.`);
  });

test("output uses the same extra literal spans for language detection and actual masking", () => {
  const text = "已更新README.md文件和 Sample 的说明，Please review docs/config.json and verify the result。";
  const parts = splitLiterals(text, { output: true });
  assert.equal(parts.map((part) => part.text).join(""), text);
  for (const value of ["README.md", "docs/config.json", "Sample"]) {
    assert.ok(
      parts.some((part) => part.literal && part.text === value),
      value,
    );
    assert.equal(proseText(text, { output: true }).includes(value), false);
  }
  const p = prepareTranslation(text, { config, output: true });
  for (const value of ["README.md", "docs/config.json", "Sample"])
    assert.ok(askedParts(p).every((part) => !part.prompt.includes(value)));
  const result = finishTranslation(
    p,
    askedParts(p).map((part) => reply(part.prompt.replace("Please review", "请检查").replace(" and ", " 和 "))),
  );
  assert.equal(result.text, text.replace("Please review", "请检查").replace(" and ", " 和 "));
});

test("substantive English is translated once without resending any already-Chinese section", async () => {
  const text = `${chinese}\r\n\r\nPlease review the result in src/app.ts.\r\n\r\n${chinese}\n`;
  let calls = 0;
  const result = await translateOutput(text, {
    config,
    complete: (context) => {
      calls++;
      const prompt = context.messages[0].content[0].text;
      assert.ok(!prompt.includes("已经完成"));
      assert.ok(!prompt.includes("src/app.ts"));
      assert.ok(prompt.length < 200, "Only English and short placeholders reach the model");
      return reply(prompt.replace("Please review the result in", "请检查结果："));
    },
  });
  assert.equal(result.status, "translated", result.error);
  assert.equal(result.text, text.replace("Please review the result in", "请检查结果："));
  assert.equal(calls, 1);
});

test("a damaged already-Chinese placeholder fails without a repair or partially changed display", async () => {
  let calls = 0;
  const result = await translateOutput(`${chinese}\nPlease review.`, {
    config,
    complete: () => {
      calls++;
      return reply("请检查。");
    },
  });
  assert.equal(result.status, "failed");
  assert.match(result.error, /protected literals/);
  assert.equal(result.text, undefined);
  assert.equal(calls, 1);
});

for (const text of [
  `${chinese}\nPlease review the result.`,
  `This is a substantial English introduction that contains more than twelve words and must remain eligible for translation.\n\n${chinese}`,
  `Please review the diagram.\n\n已完成。`,
  `Please review.\n\n\` ${chinese} \``,
  `Please review.\n\n${chinese}\nDo not deploy this build.`,
  "已完成 API checks。",
  "这一步 _really_ 重要。",
  "OK",
  "Please read 中文指南.md and verify the examples.",
])
  test(`substantive English remains eligible: ${text.slice(0, 55)}`, () => {
    assert.equal(needsTranslation(text, { output: true }), true);
    assert.equal(claudeGate(text, { output: true }), true);
  });

for (const text of [
  "Read README.md然后修改。",
  "Change the title to “你好”。",
  "请查看data.csv",
  "问题：src/app.ts",
  "请检查 用户表_v2",
])
  test(`input does not use output's tolerance: ${text}`, () => {
    assert.equal(needsTranslation(text), true);
    assert.equal(claudeGate(text), true);
  });

test("many bilingual lines coalesce into bounded requests, rather than one completion per English line", () => {
  const text = Array.from(
    { length: 100 },
    (_, i) => `第${i}节已经完成，原有内容保持不变。\nPlease verify this section.\n`,
  ).join("\n");
  const p = prepareTranslation(text, { config, output: true });
  assert.ok(askedParts(p).length < 10);
  assert.ok(askedParts(p).every((part) => !part.prompt.includes("原有内容")));
  assert.equal(
    finishTranslation(
      p,
      askedParts(p).map((part) => reply(part.prompt)),
    ).text,
    text.trimEnd(),
  );
});
