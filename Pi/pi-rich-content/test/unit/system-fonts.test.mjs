import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import katexMetrics from "katex/src/fontMetricsData.js";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { charactersOf, fontFor, fontFolders } from "../../src/pictures/system-fonts.mjs";

const covers = (ranges) => (code) => ranges.some(([from, to]) => code >= from && code <= to);
const pairs = (ends) => Array.from({ length: ends.length / 2 }, (_, i) => [ends[2 * i], ends[2 * i + 1]]);
const HAN = [0x4e00, 0x9fff];
const KANA = [0x3000, 0x30ff];
const HANGUL = [0xac00, 0xd7a3];
const CYRILLIC = [0x400, 0x4ff];
/** The name of the font a text gets among these, each with the ranges of characters it has. */
const chosen = (text, fonts, bold = false) => {
  const found = fontFor(
    text,
    bold,
    Object.entries(fonts).map(([file, ranges]) => ({ file: `/fonts/${file}`, has: covers(ranges) })),
  );
  return found && found.file.split("/").at(-1);
};

test("each system is searched where it keeps its fonts", () => {
  assert.ok(fontFolders("darwin", {}, "/synthetic").includes("/synthetic/Library/Fonts"));
  assert.match(fontFolders("win32", { WINDIR: "D:\\Win" }, "D:\\synthetic")[0], /^D:\\Win.Fonts$/u);
  assert.deepEqual(fontFolders("linux", { XDG_DATA_DIRS: "/nix/share" }, "/synthetic").slice(0, 2), [
    "/nix/share/fonts",
    "/synthetic/.local/share/fonts",
  ]);
});

test("a font file tells which characters it has", (t) => {
  const main = join(dirname(fileURLToPath(import.meta.resolve("katex"))), "fonts/KaTeX_Main-Regular.ttf");
  const has = covers(pairs(charactersOf(main)));
  const known = Object.keys(katexMetrics["Main-Regular"]).map(Number);
  assert.ok(known.length > 100 && known.every(has));
  assert.ok(![..."准дא"].some((char) => has(char.codePointAt(0))));

  // A collection of two faces: one has a few characters, the other one also some beyond the first 65,536.
  const number = (value, bytes) => Buffer.from(value.toString(16).padStart(2 * bytes, "0"), "hex");
  const cmap = (ranges) => {
    const groups = ranges.map(([from, to]) => Buffer.concat([number(from, 4), number(to, 4), number(1, 4)]));
    const size = 16 + 12 * groups.length;
    const table = [number(12, 2), number(0, 2), number(size, 4), number(0, 4), number(groups.length, 4), ...groups];
    return Buffer.concat([number(0, 2), number(1, 2), number(3, 2), number(10, 2), number(12, 4), ...table]);
  };
  const faces = [[[0x41, 0x42]], [[0x41, 0x5a], [0x20000, 0x2a6df]]].map(cmap); // prettier-ignore
  const start = 20;
  const offsets = [start, start + 28 + faces[0].length];
  const file = join(tempDir(t), "two.ttc");
  const face = (table, at) =>
    Buffer.concat([
      number(0x10000, 4),
      number(1, 2),
      number(0, 6),
      Buffer.from("cmap"),
      number(0, 4),
      number(at + 28, 4),
      number(table.length, 4),
      table,
    ]);
  const header = [Buffer.from("ttcf"), number(0x10000, 4), number(2, 4), ...offsets.map((at) => number(at, 4))];
  writeFileSync(file, Buffer.concat([...header, ...faces.map((table, index) => face(table, offsets[index]))]));
  assert.deepEqual(pairs(charactersOf(file)), [
    [0x41, 0x5a],
    [0x20000, 0x2a6df],
  ]);
  writeFileSync(file, "no font at all");
  assert.equal(charactersOf(file).length, 0);
});

test("Chinese is set in a Songti where there is one, and in a sans serif only for want of a serif", () => {
  const linux = {
    "NotoSansCJK-Regular.ttc": [HAN],
    "NotoSerifCJK-Bold.ttc": [HAN],
    "NotoSerifCJK-Regular.ttc": [HAN],
    "DejaVuSerif.ttf": [CYRILLIC],
  };
  assert.equal(chosen("准", linux), "NotoSerifCJK-Regular.ttc");
  assert.equal(chosen("准", linux, true), "NotoSerifCJK-Bold.ttc", "at the weight that is asked for");
  assert.equal(chosen("准", { "PingFang.ttc": [HAN], "Songti.ttc": [HAN] }), "Songti.ttc");
  assert.equal(chosen("准", { "msyh.ttc": [HAN], "simsun.ttc": [HAN] }), "simsun.ttc");
  assert.equal(
    chosen("准", { "NotoSerifSC[wght].ttf": [HAN], "NotoSansSC[wght].ttf": [HAN] }),
    "NotoSerifSC[wght].ttf",
  );
  assert.equal(chosen("准", { "DejaVuSerif.ttf": [CYRILLIC] }), undefined, "without one the formula stays text");
});

test("every text gets a font that has all of it, whatever that is called", () => {
  for (const name of [
    "NotoSerifCJKjp-Regular.otf",
    "msmincho.ttc",
    "meiryo.ttc",
    "YuMincho.ttc",
    "ヒラギノ明朝 ProN.ttc",
  ])
    assert.equal(chosen("ア", { "simsun.ttc": [HAN], [name]: [HAN, KANA] }), name);
  assert.equal(chosen("한", { "NotoSerifCJKsc-Regular.otf": [HAN, HANGUL] }), "NotoSerifCJKsc-Regular.otf");
  assert.equal(chosen("한", { "Songti.ttc": [HAN], "AppleMyungjo.ttf": [HANGUL] }), "AppleMyungjo.ttf");
  const files = {
    "Arial.ttf": [CYRILLIC],
    "Times New Roman Bold.ttf": [CYRILLIC],
    "Times New Roman Italic.ttf": [CYRILLIC],
    "Times New Roman.ttf": [CYRILLIC],
  };
  assert.equal(chosen("д", files), "Times New Roman.ttf");
  assert.equal(chosen("д", files, true), "Times New Roman Bold.ttf");
  assert.equal(chosen("да", { "Times New Roman.ttf": [[0x434, 0x434]], "Arial.ttf": [CYRILLIC] }), "Arial.ttf");
  const rare = {
    "Kefa Light.ttf": [[0x1200, 0x139f]],
    "KefaIII.ttf": [[0x1200, 0x139f]],
    "Mono.ttf": [[0x1200, 0x139f]],
  };
  assert.equal(chosen("ጀ", rare), "KefaIII.ttf", "a plain one before the light and the narrow");
});
