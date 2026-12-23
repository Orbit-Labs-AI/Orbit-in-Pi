import assert from "node:assert/strict";
import { test } from "node:test";
import { recoverLabelBold } from "../../src/markdown/cjk-bold.ts";

const text = (source) => ({ type: "text", raw: source, text: source });
const bolded = (tokens) => tokens.filter((token) => token.type === "strong").map((token) => token.text);

test("labels whose colon is followed by a space turn bold, with every character of the source kept", () => {
  for (const [source, expected] of [
    ["**说明： **紧跟正文", ["说明： "]],
    ["**已验证： **TypeScript", ["已验证： "]],
    ["**说明： ** 后续文字", ["说明： "]],
    ["前文 **QA / 检查： **结果与 **完成:\t**下一项", ["QA / 检查： ", "完成:\t"]],
    ["**注意：   **これは例", ["注意：   "]],
    ["**Result: **通过", ["Result: "]],
  ]) {
    const token = Object.freeze(text(source));
    const tokens = recoverLabelBold([token]);
    assert.deepEqual(bolded(tokens), expected, source);
    assert.equal(tokens.map((token) => token.raw).join(""), source);
    for (const label of tokens.filter((item) => item.type === "strong")) {
      assert.equal(label.raw, "**" + label.text + "**");
      assert.deepEqual(label.tokens, [text(label.text)]);
    }
    assert.deepEqual(token, text(source), "the native token is never mutated");
  }
});

test("everything else stays with Pi's own parser: spans it bolds, Latin labels, escapes, markup, URLs and other tokens", () => {
  const unchanged = [
    ...[
      "Plain text",
      "**“引用”**正文",
      "**说明：**正文",
      "**Note: **text",
      "5**2 equals 25",
      "**说明： ",
      "说明： **正文",
      "***说明： ***正文",
      "****说明： ****正文",
      "** 说明： **正文",
      "**说\n明： **正文",
      "**说`明`： **正文",
      "**说<em>明</em>： **正文",
      "**说\\明： **正文",
      "**说\x1b[0m明： **正文",
      "**说\u202e明： **正文",
      "https://example.invalid/**说明： **x",
      "www.example.invalid/**说明： **x",
      "folder/**说明： **x",
      "**说明：     **正文",
      String.raw`\**说明： **正文`,
      "**" + "中".repeat(600) + "： **正文",
      "**说明： **正文" + "a".repeat(65_536),
    ].map(text),
    ...["codespan", "code", "escape", "html", "latex", "link", "image", "unknown"].map((type) => ({
      ...text("**说明： **正文"),
      type,
    })),
    { ...text("**说明： **正文"), escaped: true },
    { ...text("**说明： **正文"), raw: String.raw`\*\*说明： \*\*正文` },
    { ...text("**说明： **正文"), tokens: [text("child")] },
    { type: "text", raw: "**说明： **正文" },
  ];
  for (const token of unchanged) {
    const result = recoverLabelBold([Object.freeze(token)]);
    assert.equal(result.length, 1, JSON.stringify(token).slice(0, 80));
    assert.equal(result[0], token);
  }
  const plain = [text("no delimiters")];
  assert.equal(recoverLabelBold(plain), plain, "a list without ** is returned as is");
});

test("recovery is bounded and keeps the rest of the text", () => {
  const source = "**说明： **正文 ".repeat(100);
  const tokens = recoverLabelBold([text(source)]);
  assert.equal(bolded(tokens).length, 64);
  assert.equal(tokens.map((token) => token.raw).join(""), source);
});
