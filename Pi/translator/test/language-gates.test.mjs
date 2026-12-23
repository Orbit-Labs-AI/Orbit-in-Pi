import assert from "node:assert/strict";
import test from "node:test";
import { needsTranslation as claudeNeedsTranslation } from "../claude-code/hooks/literals.js";
import { DEFAULTS, prepareTranslation, translateOutput, translatePrompt } from "../shared/core.mjs";
import { needsTranslation, proseText } from "../shared/literals.mjs";
import {
  CHINESE_ARTIFACT_ANSWER,
  CHINESE_STORAGE_ANSWER,
  ENGLISH_ARTIFACT_PROMPT,
} from "./fixtures/language-gates.mjs";

// The gate must return before touching config, history, traces or a provider.
const untouched = new Proxy({}, { get: () => assert.fail("A language bypass touched runtime state") });
const never = () => assert.fail("A language bypass started a translation");
const bypassOptions = { config: untouched, history: untouched, signal: untouched, complete: never, onStart: never };

for (const [name, text] of [
  ["document delivery with Markdown links and a table", CHINESE_ARTIFACT_ANSWER],
  ["Markdown name in Chinese prose", "已保存 Markdown 文档。"],
  ["Mermaid name in Chinese prose", "已保存 Mermaid 源文件。"],
  ["storage summary with technical labels", CHINESE_STORAGE_ANSWER],
  ["Downloads directory label", "已保存到 iCloud Downloads。"],
  ["Token usage label", "Token 用量未增加。"],
  ["plural Tokens label", "消耗了两个 Tokens。"],
  ["names touching Chinese", "已保存Markdown文档和Mermaid图源。"],
  ["emphasized names and sentence punctuation", "采用 **Markdown**、_Mermaid_，格式为 'Markdown'."],
  ["names as link labels", "附件：[Markdown](./notes.md) 和 [Mermaid](./chart.mmd)。"],
  ["name on the last text row", "图表已保存。\nMermaid"],
  ["exact acknowledgment on an otherwise Chinese last row", "已完成，PR #3 已合并，附 Markdown 文档。\nOK"],
  ["exact CRLF and trailing whitespace", `  ${CHINESE_ARTIFACT_ANSWER.replaceAll("\n", "\r\n")}\r\n  `],
  ["long Chinese technical answer", `${CHINESE_ARTIFACT_ANSWER}\n\n`.repeat(12)],
  ["a single proper name inside Chinese prose", "已更新 Sample 的文档。"],
]) {
  test(`Chinese technical output skips all translation work: ${name}`, async () => {
    assert.equal(needsTranslation(text, { output: true }), false);
    assert.equal(claudeNeedsTranslation(text, { output: true }), false, "The generated host gate must agree");
    assert.deepEqual(prepareTranslation(text, { config: untouched, output: true }), { status: "skipped", text });
    assert.deepEqual(await translateOutput(text, bypassOptions), { status: "skipped", text });
  });
}

for (const text of [
  "Markdown",
  "Mermaid",
  "Markdown and Mermaid",
  "OK",
  "Downloads",
  "Token",
  "Tokens",
  "Thanks",
  "Done",
  "文件已保存。Downloads are ready.",
  "当前 Token limit exceeded.",
  "完成。Thanks",
  "下载状态 Downloading",
  "技术文档 sample",
  "中文状态：Tokenization",
  "中文状态：Downloadsish",
  "已保存 Markdown 文档。Please review the diagram.",
  `${CHINESE_ARTIFACT_ANSWER}\nFinal English row.`,
  "已完成 API checks。",
  "这一步 _really_ 重要。",
  "Read 中文指南.md with Markdown and Mermaid.",
  "已保存 Markdownish 和 Mermaids。",
  "已保存 markdown 和 mermaid。",
  "已保存 Markdown-based 文档。",
  "已保存 Markdown's 配置。",
]) {
  test(`technical names do not hide English prose: ${text.slice(0, 65)}`, () => {
    assert.equal(needsTranslation(text, { output: true }), true);
    assert.equal(claudeNeedsTranslation(text, { output: true }), true);
  });
}

test("a real English sentence after a Chinese delivery still makes an isolated call", async () => {
  const text = `${CHINESE_ARTIFACT_ANSWER}\nPlease review the diagram.`;
  let calls = 0,
    starts = 0;
  const result = await translateOutput(text, {
    config: { ...DEFAULTS, outputEnabled: true },
    onStart: () => {
      starts++;
    },
    complete: (context) => {
      calls++;
      return {
        stopReason: "stop",
        content: [
          {
            type: "text",
            text: context.messages[0].content[0].text.replace("Please review the diagram.", "请检查图表。"),
          },
        ],
      };
    },
  });
  assert.equal(result.status, "translated", result.error);
  assert.equal(result.text, `${CHINESE_ARTIFACT_ANSWER}\n请检查图表。`);
  assert.equal(calls, 1);
  assert.equal(starts, 1);
});

for (const text of [
  "Please render the Mermaid diagram as SVG and PNG.",
  ENGLISH_ARTIFACT_PROMPT,
  "Read 中文指南.md as Markdown, then render Mermaid.",
  "Keep `中文标签` in the Mermaid diagram.",
  "```mermaid\nflowchart LR\n A[中文] --> B[结果]\n```",
]) {
  test(`English input and protected Chinese still bypass unchanged: ${text.slice(0, 65)}`, async () => {
    assert.equal(needsTranslation(text), false);
    assert.equal(claudeNeedsTranslation(text), false);
    assert.deepEqual(prepareTranslation(text, { config: untouched }), { status: "skipped", text });
    assert.deepEqual(await translatePrompt(text, bypassOptions), { status: "skipped", text });
  });
}

for (const text of [
  "请用 Mermaid 绘图，并保存 Markdown 文档。",
  "Use Markdown and label it “提交”。",
  "Please render Mermaid 然后保存。",
  "Read 第一章intro.md as Markdown.",
]) {
  test(`technical names never suppress Chinese input prose: ${text}`, () => {
    assert.equal(needsTranslation(text), true);
    assert.equal(claudeNeedsTranslation(text), true);
  });
}

test("output name recognition does not mask prose or quoted Chinese", () => {
  const text = "请用 Mermaid 绘图，并在 Markdown 中写入“提交”。";
  assert.equal(proseText(text), text);
  const prepared = prepareTranslation(text, { config: DEFAULTS });
  assert.equal(prepared.status, "prepared");
  assert.equal(prepared.parts.length, 1);
  assert.equal(prepared.parts[0].prompt, text);
});

test("name matching remains linear on long near-matches", () => {
  for (const text of [
    `中文 Markdown${".".repeat(100000)}review`,
    `中文 ${"_".repeat(100000)}Mermaids`,
    `中文 Mermaid${"-".repeat(100000)}review`,
  ]) {
    const start = performance.now();
    needsTranslation(text, { output: true });
    claudeNeedsTranslation(text, { output: true });
    assert.ok(performance.now() - start < 2000, "A bounded name check must not backtrack quadratically");
  }
});
