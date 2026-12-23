import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createRecall } from "../shared/recall.mjs";

const record = { original: "请检查", translated: "Please check.", submitted: "Please check.\n\nAnswer in Chinese." };

test("Claude's copy of the recall pairs is the shared module, byte for byte", () => {
  const shared = readFileSync(new URL("../shared/recall.mjs", import.meta.url), "utf8");
  assert.equal(
    readFileSync(new URL("../claude-code/hooks/recall.js", import.meta.url), "utf8"),
    "// Generated from shared/recall.mjs; run npm run sync:shared. Do not edit.\n" + shared,
  );
});

test("a stored row's English put back in the prompt box maps to its exact original", () => {
  const recall = createRecall();
  assert.equal(recall.hasEnglish(), false);
  recall.remember(record);
  assert.equal(recall.hasEnglish(), true);
  for (const text of [record.translated, record.submitted])
    assert.equal(recall.originalOf(text).original, record.original);
  assert.equal(recall.originalOf("Unrelated English"), undefined);
  assert.equal(recall.originalOf(record.original), undefined, "An original is never mapped again");
});

test("English the person typed or pasted themselves stays as it is", () => {
  const recall = createRecall();
  recall.remember(record);
  recall.edited(record.translated);
  assert.equal(recall.originalOf(record.translated), undefined);
  recall.edited("");
  assert.equal(recall.originalOf(record.translated).original, record.original);
});

test("ambiguous English never guesses which Chinese original to restore", () => {
  const recall = createRecall();
  recall.remember(record);
  recall.remember(record);
  assert.equal(recall.originalOf(record.translated).original, record.original, "The same pair twice is not ambiguous");
  recall.remember({ ...record, original: "麻烦检查" });
  recall.remember(record);
  assert.equal(recall.originalOf(record.translated), undefined);
  assert.equal(recall.originalOf(record.submitted), undefined);
});

test("an unchanged original the person did not type replays its record, once per submission", () => {
  const recall = createRecall();
  recall.remember(record);
  // From the prompt history: the person's last edit left other text.
  recall.edited("an earlier draft");
  assert.equal(recall.takeReplay(record.original), record);
  assert.equal(recall.takeReplay(record.original), record, "Each submission of the recalled text replays");
  // Typed out again, or edited, it is translated as usual.
  recall.edited(record.original);
  assert.equal(recall.takeReplay(record.original), undefined);
  recall.edited(record.original + "，谢谢");
  assert.equal(recall.takeReplay(record.original + "，谢谢"), undefined);
  assert.equal(recall.takeReplay("Other input"), undefined);
});

test("recall ignores incomplete records and never grows without a bound", () => {
  const recall = createRecall();
  for (const value of [
    undefined,
    null,
    {},
    { original: 4, translated: "test" },
    { original: "" },
    { original: "same", translated: "same" },
  ])
    recall.remember(value);
  assert.equal(recall.hasEnglish(), false);
  for (let i = 0; i < 1002; i++) recall.remember({ original: `原文 ${i}`, translated: `Translation ${i}` });
  assert.equal(recall.originalOf("Translation 0"), undefined);
  assert.equal(recall.originalOf("Translation 1001").original, "原文 1001");
  assert.equal(recall.takeReplay("原文 0"), undefined);
  assert.equal(recall.takeReplay("原文 1001").translated, "Translation 1001");
});
