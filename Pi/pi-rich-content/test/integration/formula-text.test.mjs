import assert from "node:assert/strict";
import { test } from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { MathCache } from "../../src/pictures/math-cache.ts";
import { typesetCells } from "../../src/pictures/math-typeset.mjs";
import { fontFor } from "../../src/pictures/system-fonts.mjs";
import { inkOf } from "../support/ink.mjs";

const cells = { mode: "display", cellWidthPx: 14, cellHeightPx: 32, maxColumns: 80, maxRows: 32 };
const picture = (source) => typesetCells({ source, foreground: "#dddddd", ...cells });
const ink = (source) => inkOf(picture(source));
/** The first and the last column of every part of a picture that stands apart from the others. */
const partsOf = ({ columns }) =>
  columns.reduce((parts, x) => {
    if (x - 1 === parts.at(-1)?.[1]) parts.at(-1)[1] = x;
    else parts.push([x, x]);
    return parts;
  }, []);

test("text in any script is set where it stands, and tall enough for what is above and below it", () => {
  for (const text of ["准确率", "准确率（Recall）", "Точность", "한국어", "ひらがな", "العربية", "10 m²", "①"])
    assert.ok(ink(`\\text{${text}}`).columns.length > 20, text);
  assert.ok(ink("准").columns.length > 20, "also outside \\text");
  const wide = (source) => ink(source).columns.length;
  assert.ok(wide("n_{\\text{样本}}") < wide("n\\text{样本}") - 20, "an index is smaller");
  // The bar of a fraction keeps its distance: a row without ink above it and one below it.
  const { rows, full } = ink("\\frac{\\text{准确率}}{\\text{全部样本}}");
  const gaps = rows.filter((row, index) => index && row !== rows[index - 1] + 1);
  assert.equal(gaps.length, 2, "text, bar and text do not touch");
  assert.ok(full.columns.length === 0);
  assert.equal(picture("\\text{①\ufe0f x\u200d}").data, picture("\\text{① x}").data, "what is invisible needs no font");
  for (const nowhere of ["\u{10fffd}", "👍"]) assert.throws(() => picture(`\\text{${nowhere}}`), /unavailable font/u);
});

test("a text too long for any line is refused before its characters are drawn", () => {
  const long = Array.from({ length: 1000 }, (_, index) => String.fromCodePoint(0x4e00 + index)).join("");
  assert.throws(() => picture(`\\text{${long}}`), /too many characters/u);
});

test("every character of a text has a shape of its own, at the weight that was asked for", () => {
  const { data } = picture("\\text{准确率}");
  for (const other of ["\\text{准准准}", "\\text{率确准}", "\\textbf{准确率}"])
    assert.notEqual(picture(other).data, data, other);
  assert.notEqual(picture("\\textbf{Точность}").data, picture("\\text{Точность}").data);
});

test("a space in a text takes its room, whichever of Unicode's it is", () => {
  const gap = (space) => {
    const [first, second] = partsOf(ink(`\\text{一${space}一}`));
    return second[0] - first[1];
  };
  // An ideographic space is as wide as a character, a thin one about a fifth of that.
  assert.ok(Math.abs(gap("\u3000") - gap("") - 64) < 3, `${gap("\u3000")}`);
  for (const thin of ["\u2009", "\u202f"])
    assert.ok(gap(thin) > gap("") + 4 && gap(thin) < gap("") + 30, `${gap(thin)}`);
  assert.ok(picture("\\text{12\u202f345}").columns >= picture("\\text{12345}").columns, "within a number");
});

test("words that are read from right to left stand in that order, with their numbers between them", () => {
  const widths = (text) => partsOf(ink(`\\text{${text}}`)).map(([left, right]) => right - left);
  const same = (text, ...parts) => {
    const [shown, expected] = [widths(text), parts.flatMap(widths)];
    assert.equal(shown.length, expected.length, text);
    for (const [index, width] of shown.entries())
      assert.ok(Math.abs(width - expected[index]) <= 2, `${text}: ${shown}`);
  };
  same("א ב ג", "ג", "ב", "א");
  same("אב, ג", "ג", ",", "אב");
  same("a א ב b", "a", "ב", "א", "b");
  const [number, word] = [widths("א 111111").reduce((sum, width) => sum + width), widths("א")[0]];
  assert.ok(
    number > 3 * word && widths("א 111111").at(-1) >= word - 2,
    "a number stands at the left of the word before",
  );
});

test("the syllables of a word stand side by side, where some have several letters", (t) => {
  const width = (text) => ink(`\\text{${text}}`).columns.length;
  for (const syllables of [
    ["कि", "ता", "ब"],
    ["हि", "न्दी"],
    ["নি", "র্ভু", "ল", "তা"],
    ["తె", "లు", "గు"],
    ["രീ", "തി"],
    ["น้ำ", "ใจ"],
  ]) {
    const word = syllables.join("");
    if (!fontFor(word, false)) t.diagnostic(`no font for ${word}`);
    else {
      const [whole, parts] = [width(word), syllables.reduce((sum, syllable) => sum + width(syllable), 0)];
      assert.ok(whole > 0.93 * parts, `${word}: ${whole} pixels, its syllables ${parts}`);
    }
  }
});

test("a formula looks the same whatever its worker has drawn before", async (t) => {
  const words = ["Йог", "ёлка", "باب", "الْعَرَبِيَّةُ", "תּוֹרָה", "तन्त्र", "ญี่ปุ่น", "\\textbf{Йо}"].map(
    (word) => `\\text{${word}}`,
  );
  const letters = [..."ога", ..."با", ..."ר", ..."तर", ..."ญป"].map(
    (letter) => `\\frac{\\text{${letter}}}{\\text{${letter}}}`,
  );
  const drawn = async (cache, sources) => {
    const requests = sources.map((source) => ({ source, foreground: "#dddddd", emPx: 32, cells }));
    for (const request of requests) cache.get(request);
    await until(
      () => !cache.status().pending,
      () => "the pictures",
    );
    return requests.map((request) => {
      const { rows, baselinePx, data } = cache.get(request);
      return { rows, baselinePx, data: data.base64() };
    });
  };
  const [cold, warm] = [new MathCache(() => {}), new MathCache(() => {})];
  t.after(() => Promise.all([cold.dispose(), warm.dispose()]));
  const first = drawn(cold, letters);
  await drawn(warm, words);
  assert.deepEqual(await drawn(warm, letters), await first);
});
