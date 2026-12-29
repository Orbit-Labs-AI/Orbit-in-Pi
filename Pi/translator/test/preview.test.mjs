import assert from "node:assert/strict";
import test from "node:test";
import { displayText, formatPreview } from "../shared/preview.mjs";

test("plain preview automatically shows full original and translated prompts", () => {
  const original = "请检查代码。\n不要修改文件。";
  const translated = "Please inspect the code.\nDo not change files.";
  const preview = formatPreview({ original, translated });
  assert.ok(preview.includes(`Original prompt:\n${original}`));
  assert.ok(preview.includes(`English translation:\n${translated}`));
  assert.ok(preview.indexOf(original) < preview.indexOf(translated));
});

test("failure preview keeps the original visible and clearly marks submission blocked", () => {
  const preview = formatPreview({ original: "请检查", error: "Prompt NOT sent: timed out" });
  assert.match(preview, /Original prompt:\n请检查/);
  assert.match(preview, /Translation error:\nPrompt NOT sent/);
});

test("terminal controls are neutralized for display without mutating trace data", () => {
  const data = { original: "你好\r\n\u001b[2J危险\u202efdp.exe", translated: "Hello" };
  const original = data.original;
  assert.equal(displayText(data.original), "你好\n�[2J危险�fdp.exe");
  assert.ok(!formatPreview(data).includes("\u001b[2J"));
  assert.equal(data.original, original);
});
