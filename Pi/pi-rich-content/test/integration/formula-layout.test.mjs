import assert from "node:assert/strict";
import { test } from "node:test";
import { FORMULA, formulas, SMALL, TALL } from "../support/formulas.mjs";
import { sdk, tui } from "../support/host.mjs";

test("a formula too tall for a line gets rows of its own, and the text goes on after it", async (t) => {
  const { show } = formulas(t);
  const { rows, pictures } = await show(`Small $x$ and ${TALL}, then $y$ ends.`, 40);
  assert.deepEqual(
    pictures.map((picture) => picture.rows),
    [1, 3, 1],
    "the others stay in their line",
  );
  assert.match(rows[0], /^Small #+ and$/);
  assert.match(rows[1], /^ +#+$/, "it is centered");
  assert.match(rows[2], /^ +#+,$/, "a comma stays with its formula");
  assert.match(rows[4], /^then #+ ends\.$/);
  assert.equal(rows.length, 5, "no empty rows");
});

test("a formula with rows of its own fits into lists, quotes, headings, bold text and table cells", async (t) => {
  const { show } = formulas(t);
  assert.equal((await show(`${TALL} first`, 40)).rows.length, 4, "no empty row before it");
  assert.match((await show(`- item ${TALL} more`, 40)).rows.at(-1), /^ {2}more$/);
  assert.match((await show(`> quote ${TALL}.`, 40)).rows[2], /^│ +#+\.$/);
  assert.match((await show(`### Title ${TALL} more`, 40)).rows.at(-1), /more$/);
  assert.equal((await show(`a **bold ${TALL} text** b`, 40)).pictures[0].rows, 3);
  const { lines, pictures } = await show(`| a | b |\n|---|---|\n| $x$ | ${TALL} |`, 40);
  assert.deepEqual(
    pictures.map(({ rows }) => rows),
    [1, 3],
  );
  assert.equal(new Set(lines.map((line) => tui.visibleWidth(line))).size, 1, "the frame of the table stays closed");
});

test("a picture is a word: no line break cuts it, and no letter beside it is lost", async (t) => {
  const { show } = formulas(t);
  const formula = String.raw`$\theta\leftarrow\theta-\eta g$`;
  const texts = [
    `其中${formula}是更新规则，${formula}，然后（${formula}）重复直到收敛为止。`,
    `The rule ${formula}, or (${formula}) for short, holds${formula}${formula} until it ends.`,
    `${"a".repeat(40)}${formula}${"b".repeat(40)}`,
    `| 名称 | 公式 |\n|---|---|\n| 更新${formula}规则 | (${formula})=${"c".repeat(20)} |`,
    `- 列表${formula}里的公式${formula}也是这样`,
  ];
  // Cells of one row stand side by side, so their letters are only counted.
  const letters = (text) => [...text.replace(/[^\p{L}]/gu, "")].sort().join("");
  for (const source of texts)
    for (let width = 24; width <= 90; width++) {
      const { rows, pictures } = await show(source, width);
      assert.equal(pictures.length, source.split(formula).length - 1, `${width}: ${source}`);
      assert.equal(letters(rows.join("")), letters(source.replaceAll(formula, "")), `${width}: ${source}`);
    }
});

const table = (columns, ...cells) =>
  `| ${columns.map((_, i) => "abcd"[i]).join(" | ")} |\n|${columns.join("|")}|\n| ${cells.join(" | ")} |`;
/** Where a formula can stand, each with something beside it that a line break or an alignment could trip over. */
const PLACES = {
  prose: `before${FORMULA}after ${TALL}, then ${SMALL}。 这是${TALL}。 👩‍👧‍👦${FORMULA}!`,
  link: `[123456${FORMULA}abc](https://example.com) and [a ${TALL} b](https://example.com)`,
  styles: `**bold${FORMULA}xy** *italic ${TALL}!* <u>under${FORMULA}line</u><br>end`,
  list: `- abcdef${FORMULA}\n  - ${TALL}, then ${SMALL}!\n    1. [x${FORMULA}y](https://example.com)`,
  quote: `> > abcde${FORMULA} ${TALL}! [q${FORMULA}r](https://example.com)\n>\n> 1. ${TALL}`,
  heading: `###### header${FORMULA}\n\n### ${TALL} after\n\n# [t${FORMULA}](https://example.com)`,
  "left column": table(["---", "---"], `[abc${FORMULA}q](https://example.com)`, `${TALL}, next`),
  "right column": table(["--:", "--:"], SMALL, `so ${TALL}, next`),
  "centered column": table([":-:", ":-:"], `${TALL}。 next`, SMALL),
  "four columns": table(["---", ":-:", "--:", "---"], TALL, FORMULA, `${TALL}.`, `<b>${SMALL}</b><br>${FORMULA}`),
  "table in a quote": table(["---", "--:"], `ab${FORMULA}abc`, `${TALL};`).replace(/^/gm, "> "),
  "table header": `| ${SMALL} ${TALL}! | ${FORMULA} |\n|--:|:-:|\n| a | b |`,
};

for (const [name, options] of [
  ["boxed frames", { frames: () => "boxed" }],
  ["open frames", { frames: () => "open" }],
  ["Pi's own layout", { layout: () => false }],
])
  test(`a picture stays in one piece wherever it stands, at every width: ${name}`, async (t) => {
    const { show } = formulas(t, options);
    sdk.initTheme("dark", false);
    const theme = sdk.getMarkdownTheme();
    for (const [place, source] of Object.entries(PLACES)) {
      const all = source.split(/[^$]\$[^$]+\$/).length - 1;
      for (let width = 8; width <= 100; width++) {
        const { pictures } = await show(source, width, { theme }).catch((error) =>
          assert.fail(`${place}, ${width}: ${error.message}`),
        );
        // In a narrow column a formula can stay text.
        if (width >= 60) assert.equal(pictures.length, all, `${place}, ${width}`);
      }
    }
  });

test("a link goes on behind a line break, over the picture and the text after it", async (t) => {
  const { show } = formulas(t);
  const { lines, rows } = await show(`[123456789012345678${FORMULA}def](https://example.com)`, 20);
  assert.deepEqual(rows, ["123456789012345678", "#####def"]);
  for (const line of lines)
    assert.match(line.replace(/\x1b\[[\d;]*m/g, ""), /^\x1b\]8;;https:\/\/example\.com\x1b\\.*\x1b\]8;;\x1b\\ *$/);
});

test("the rows of a tall formula begin in one column, with room for what follows it", async (t) => {
  const { show } = formulas(t);
  const cells = async (align) =>
    (await show(table(["---", align], "x", `${TALL}, next`), 60)).rows.filter((row) => /#/.test(row));
  const left = (rows) => rows.map((row) => row.indexOf("#"));
  for (const align of [":--", ":-:", "--:"]) {
    const rows = await cells(align);
    assert.equal(rows.length, 3);
    assert.equal(new Set(left(rows)).size, 1, align);
    assert.match(rows[1], /#,/, align);
  }
  const { rows } = await show(table(["---", "---"], "x", TALL), 10);
  assert.deepEqual(rows, ["a", "  x", "b", "  ######", "  ######", "  ######"], "in a narrow record below its label");
});

test("formulas stay text in a Pi that would take the cells of a picture apart", async (t) => {
  const narrow = { ...tui, visibleWidth: (text) => tui.visibleWidth(text.replaceAll("\u0903", "")) };
  const { rows } = await formulas(t, {}, narrow).show("See $x^2$.", 40);
  assert.deepEqual(rows, ["See x²."]);
});

test("text with many pictures is wrapped in one pass, wherever it stands", (t) => {
  let characters = 0;
  const host = {
    ...tui,
    wrapTextWithAnsi(text, width) {
      characters += text.length;
      return tui.wrapTextWithAnsi(text, width);
    },
  };
  const { markdown } = formulas(t, {}, host);
  const wrapped = (pictures) => {
    characters = 0;
    // Every line ends within a formula, so that each has to move to the next one.
    const text = `${"x".repeat(17)}${FORMULA} `.repeat(pictures);
    markdown(["", "- ", "> ", "### "].map((before) => before + text).join("\n\n")).render(20);
    return characters;
  };
  const [some, twice] = [wrapped(64), wrapped(128)];
  assert.ok(some > 64 * 17 && twice <= 2.1 * some, `${some} characters, then ${twice}`);
});
