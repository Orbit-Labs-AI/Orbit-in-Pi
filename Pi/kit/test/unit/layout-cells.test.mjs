import assert from "node:assert/strict";
import test from "node:test";
import { cellWidth, clip, shorten, wrapLine, wrapText, wrapWithin } from "../../src/layout/cells.ts";
import { NAME } from "../support/layout.mjs";

test("no text is measured narrower than Pi measures it, or a row would lose its end", async () => {
  const { visibleWidth } = await import("@earendil-works/pi-tui");
  const wrong = [];
  // Nothing is assigned between the third plane and the last selectors.
  for (let code = 0x20; code <= 0xe01ef; code = code === 0x3ffff ? 0xe0000 : code + 1) {
    const char = String.fromCodePoint(code);
    if (/[\p{Unassigned}\p{Surrogate}]/u.test(char)) continue;
    const [own, host] = [cellWidth(char), visibleWidth(char)];
    if (own < host || (own !== host && /\p{Emoji}/u.test(char))) wrong.push(code.toString(16));
  }
  assert.deepEqual(wrong, []);
  const words = [
    "⚡3",
    "✅ done",
    "⭐️",
    "⚠ low",
    "⚠️ low",
    "🇨🇳",
    "👩‍💻",
    "👍🏽",
    "1️⃣",
    "Café",
    "Cafe\u0301",
    "a\u200bb",
    "각",
    "한글",
    NAME,
  ];
  for (const text of words) assert.equal(cellWidth(text), visibleWidth(text), text);
  for (const text of ["กำลัง", "क्षि", "ကျွန်ုပ်", "ﾊﾟ"]) assert.ok(cellWidth(text) >= visibleWidth(text), text);
  assert.equal(cellWidth("\x1b[1;31mred\x1b[0m 红"), 6);
});

test("wrapped text keeps every character, its indentation, and punctuation beside its Chinese word", () => {
  const line =
    "    工程团队完成了新版本的build，并更新了版本记录（图表、目录），详细报告和测试数据保存在 /a/very/long/path/without/any/blank";
  for (let width = 8; width <= 60; width++) {
    const rows = wrapLine(line, width);
    assert.equal(rows.join("").replaceAll(" ", ""), line.replaceAll(" ", ""), `at ${width}`);
    for (const row of rows) {
      assert.ok(cellWidth(row) <= width, `${width}: ${row}`);
      assert.match(row, /^ {4}\S/, "code keeps its shape");
      if (width >= 20) assert.doesNotMatch(row.trim(), /^[，、）]|[（]$/, `${width}: ${row}`);
    }
  }
  assert.deepEqual(wrapText("a\tb\r\n\x1b]2;title\x07c\u202e", 20), ["a   b", "c"]);
  assert.deepEqual(wrapLine("", 10), [""]);
  assert.deepEqual(wrapLine("👩‍💻👩‍💻👩‍💻", 5), ["👩‍💻👩‍💻", "👩‍💻"], "a pictograph is never torn apart");
});

test("a shortened name keeps its beginning and its end, so that similar names stay apart", () => {
  const names = ["research-lab/large-context-reasoning-2026-v4", "research-lab/large-context-reasoning-2026-v5"];
  assert.deepEqual(
    names.map((name) => shorten(name, 20)),
    ["research-l…g-2026-v4", "research-l…g-2026-v5"],
  );
  for (let width = 0; width <= 60; width++) assert.ok(cellWidth(shorten(NAME, width)) <= width, String(width));
  assert.equal(shorten("short", 5), "short");
});

test("a limited number of rows keeps whole words where they fit and both ends of longer names", () => {
  assert.deepEqual(wrapWithin("an answer in another chat · “High.”", 27, 2), [
    "an answer in another chat ·",
    "“High.”",
  ]);
  for (const width of [12, 19, 27, 80]) {
    for (const limit of [1, 2, 3, 8]) {
      const rows = wrapWithin("A/文件/" + "👩‍💻工作/".repeat(1000) + "Z.pdf", width, limit);
      assert.ok(rows.length <= limit);
      for (const row of rows) assert.ok(cellWidth(row) <= width && row.isWellFormed(), row);
      assert.match(rows.join(""), /^A\/.*….*Z\.pdf$/u);
    }
  }
});

test("a styled row is cut at its last cell and keeps its styles", () => {
  assert.equal(clip("\x1b[31m红色\x1b[39m text", 5), "\x1b[31m红色\x1b[39m ");
  assert.equal(clip("\x1b[31m红色\x1b[39m", 3), "\x1b[31m红\x1b[39m");
});
