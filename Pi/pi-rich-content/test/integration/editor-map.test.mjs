import assert from "node:assert/strict";
import { test } from "node:test";
import { Document } from "../../src/input/document.ts";
import { backspace, indent, newline, outdent } from "../../src/input/edits.ts";
import { fixture } from "../support/field.mjs";
import { plainTheme, tui } from "../support/host.mjs";
import { randomly } from "../support/random.mjs";

const WORDS = [
  ["word", "a", "longer-word", "中文", "加粗的内容", "한국어", "😀", "👍🏽", "e\u0301", "x_y", "end."],
  [
    "**bold**",
    "**two words**",
    "_it_",
    "`code`",
    "``a`b``",
    "$x_i$",
    "$\\frac{a}{b}$",
    "~~no~~",
    "**_both_**",
    "***all***",
  ],
  ["[link](https://example.com/a/long/path?with=query)", "https://a.example/b", "![p](a.png)", "**中文**", "**a**_b_"],
  ["\\*", "**", "_", "$", "`", "[x]", "<b>", "| ", "&amp;", "[Image #1]", "("],
].flat();

function randomDraft({ below, pick, some }) {
  const words = (most) => some(most, () => pick(WORDS), pick([" ", " ", ""]));
  const LINES = [
    [() => "", () => "  ", () => words(12), () => words(25), () => `# ${words(4)}`, () => `### ${words(12)}`],
    [() => `- ${words(12)}`, () => `  - ${words(9)}`, () => `    more ${words(5)}`, () => "- "],
    [() => `- [ ] ${words(9)}`, () => `- [x] ${words(3)}`, () => `${below(20)}. ${words(9)}`],
    [() => `> ${words(12)}`, () => `> > ${words(6)}`, () => `> - ${words(8)}`],
    [
      () => "```js",
      () => "```",
      () => `const a = 'x'; // ${words(4)}`,
      () => "$$",
      () => "\\frac{a}{b}",
      () => "$$ x^2 $$",
    ],
    [() => "| a | b |", () => "|---|:-:|", () => `| ${words(2)} | ${words(2)} |`],
    [() => `| a wide head | b |\n|--:|:-:|\n| ${words(1)} | ${words(2)} |`],
    [
      () => "---",
      () => "===",
      () => "<div>",
      () => "[r]: http://x.example",
      () => `[t][r] ${words(3)}`,
      () => "./pic.png",
    ],
  ].flat();
  // Anything may stand in a quote or an item, also what makes no sense there.
  const NESTED = ["> ", "  ", "- ", "   ", "1. ", "> - ", "> > ", "    "];
  return some(12, () => (below(3) ? "" : pick(NESTED)) + pick(LINES)(), "\n");
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const steps = (line) => [...segmenter.segment(line)].map(({ index }) => index);
const CURSOR = /\x1b_pi:c\x07\x1b_pi:fc\x07(.*?)\x1b_pi:\/fc\x07/;

/** Checks everything that holds for a cursor, wherever it is; says how many places there were. */
function walk(f, width, { below }, name) {
  const { editor } = f;
  // With padding the text has a column more, which the cursor takes otherwise.
  const padding = 1 + below(3);
  let shape;
  let places = 0;
  editor.state.lines.forEach((line, index) => {
    for (const col of [...steps(line), line.length]) {
      if (below(3)) continue;
      places++;
      f.place(index, col);
      const where = `${name}, line ${index}, column ${col}`;
      const rows = editor.render(width + 1).slice(1, -1);
      const layout = editor.getVisualLayout(width);
      const now = layout.rows.map(({ length, logicalLine, startCol }) => [logicalLine, startCol, length]);
      assert.deepEqual(now, (shape ??= now), `no row moves: ${where}`);
      assert.equal(rows.length, now.length, where);
      for (const row of rows) assert.ok(tui.visibleWidth(row) <= width + 1, `every row fits: ${where}`);
      const y = editor.findCurrentVisualLine(layout);
      const [before, under] = rows[y].split(CURSOR);
      assert.notEqual(under, undefined, `the cursor shows on its row: ${where}`);
      if (width < 5) continue;
      const character = segmenter.segment(line.slice(col))[Symbol.iterator]().next().value?.segment;
      const [, start, length] = now[y];
      if (col < start + length)
        assert.equal(under.replace("│", "|"), character, `the cursor marks its character: ${where}`);
      editor.setPaddingX(padding);
      editor.render(width + 2 * padding);
      const x = padding + tui.visibleWidth(before);
      editor.handleMouse({ type: "click", button: "left", x, y: y + 1, width: width + 2 * padding, height: 0 });
      const back = editor.getCursor();
      editor.setPaddingX(0);
      f.place(index, col);
      assert.deepEqual(back, { line: index, col }, `a click there finds the place again: ${where}`);
    }
  });
  return places;
}

/** Up and Down reach every end of a draft, whatever is in it. */
function climb(f, width, name) {
  const { editor } = f;
  const row = () => editor.findCurrentVisualLine(editor.getVisualLayout(width));
  const last = editor.getVisualLayout(width).rows.findLastIndex((shown) => !shown.row.under);
  for (const [key, line, goal] of [
    ["Down", 0, last],
    ["Up", editor.state.lines.length - 1, 0],
  ]) {
    f.place(line, key === "Down" ? 0 : editor.state.lines[line].length);
    for (let at = row(); at !== goal;) {
      f.press(key);
      const next = row();
      assert.ok(key === "Down" ? next > at : next < at, `${key} goes on from row ${at}: ${name}`);
      at = next;
    }
  }
}

for (const seed of [1, 2, 3, 4])
  test(`screen and text belong together in any draft, at any width (seed ${seed})`, (t) => {
    const f = fixture(t);
    f.editor.tui.terminal.rows = 4000;
    const random = randomly(seed);
    let places = 0;
    for (let draft = 0; draft < 60; draft++) {
      const source = randomDraft(random);
      const width = random.pick([1, 2, 3, 5, 9, 14, 24, 40, 80]);
      const name = JSON.stringify({ source, width });
      f.editor.setText(source);
      f.editor.render(width + 1);
      places += walk(f, width, random, name);
      climb(f, width, name);
      const covered = f.editor.state.lines.map(() => 0);
      for (const { length, logicalLine, row, startCol } of f.editor.getVisualLayout(width).rows) {
        if (row.under) continue;
        assert.equal(startCol, covered[logicalLine], `rows follow each other: ${name}`);
        covered[logicalLine] += length;
      }
      assert.deepEqual(
        covered,
        f.editor.state.lines.map((line) => line.length),
        `all text is on a row: ${name}`,
      );
    }
    assert.ok(places > 1000);
  });

test("a place in a long line is the start of what one sees there, be it a flag, an accent or a label over several rows", (t) => {
  const f = fixture(t);
  const { editor } = f;
  editor.tui.terminal.rows = 4000;
  const { below, pick, some } = randomly(8);
  const LABELS = ["[paste #7 +20 lines]", "[paste #12 4096 chars]", `[paste #7 ${"0".repeat(220)}1 chars]`];
  const PLAIN = [
    "word",
    "中文",
    "加粗的内容",
    "👍🏽",
    "👩‍👩‍👧‍👦",
    "🇨🇳🇺🇸",
    "e\u0301\u0323",
    "한국어",
    "[no label]",
    "[paste #9 +3 lines]",
    "]",
    "[",
    "end.",
  ];
  let cut = 0;
  for (let draft = 0; draft < 60; draft++) {
    const line = `t${some(40, () => pick(below(4) ? PLAIN : LABELS), pick([" ", " ", ""]))}`;
    const width = 5 + below(28);
    editor.setText(line);
    editor.pastes.set(7, "a").set(12, "b");
    editor.render(width + 1);
    const segments = [...editor.segment(line, "grapheme")].map(({ index, segment }) => ({
      index,
      end: index + segment.length,
    }));
    const { rows } = editor.getVisualLayout(width);
    rows.forEach(({ length, startCol }, row) => {
      const end = startCol + length;
      const here = segments.filter((part) => part.index < end && part.end > startCol);
      if (here[0].index < startCol) cut++;
      const x = below(width + 3);
      let used = 0;
      const under = here.find((part) => {
        used += tui.visibleWidth(line.slice(Math.max(part.index, startCol), Math.min(part.end, end)));
        return x < used;
      });
      // Behind the text the cursor stands at the end of the line, or on the last character of a row that goes on.
      const col = under?.index ?? (row === rows.length - 1 ? line.length : here.at(-1).index);
      editor.handleMouse({ type: "click", button: "left", x, y: row + 1, width: width + 1, height: 0 });
      assert.deepEqual(editor.getCursor(), { line: 0, col }, JSON.stringify({ line, width, row, x }));
    });
    f.place(0, line.length);
    for (let step = 0; step < 6; step++) {
      f.press(pick(["Up", "Up", "Down"]));
      const { col } = editor.getCursor();
      assert.ok(
        col === line.length || segments.some(({ index }) => index === col),
        JSON.stringify({ line, width, col }),
      );
    }
  }
  assert.ok(cut > 20, `${cut} rows began within a label`);
});

test("a step up or down in a line of many thousand characters reads only what is near it", (t) => {
  const f = fixture(t);
  const { editor } = f;
  const segment = editor.segment;
  let read = 0;
  editor.segment = function (text, mode) {
    read += text.length;
    return segment.call(this, text, mode);
  };
  editor.setText("one log line, [as wide] as a file ".repeat(1500));
  editor.render(80);
  for (const key of ["Up", "Up", "Down", "Up"]) {
    const before = editor.getCursor().col;
    read = 0;
    f.press(key);
    assert.notEqual(editor.getCursor().col, before);
    assert.ok(read < 1000, `${key} read ${read} of ${editor.getText().length} characters`);
    editor.render(80);
  }
});

/** What a draft says, without the signs and numbers that edits may change. */
const wordsOf = (lines) => lines.join("").replace(/[\s\d\-+*>.)[\]xX#]/g, "");

test("no key loses a word or the cursor, wherever it is pressed", () => {
  const random = randomly(7);
  const EDITS = { newline, indent, outdent, backspace };
  let made = 0;
  for (let draft = 0; draft < 250; draft++) {
    const lines = randomDraft(random).split("\n");
    const document = new Document(lines);
    lines.forEach((text, line) => {
      for (const col of [...steps(text), text.length]) {
        for (const [name, edit] of Object.entries(EDITS)) {
          const after = edit(document, { line, col });
          if (!after) continue;
          made++;
          const where = `${name} at ${line}:${col} of ${JSON.stringify(lines)}`;
          assert.equal(wordsOf(after.lines), wordsOf(lines), where);
          assert.ok(after.col >= 0 && after.col <= after.lines[after.line]?.length, where);
          assert.ok(Math.abs(after.lines.length - lines.length) <= 1, where);
          assert.deepEqual(document.text, lines, "the draft before it is still what it was");
        }
      }
    });
  }
  assert.ok(made > 5000);
});

test("text without Markdown breaks where Pi's own editor breaks it", (t) => {
  const f = fixture(t);
  const { below, pick, some } = randomly(5);
  const PLAIN = [
    "word",
    "a",
    "longer-word",
    "中文",
    "加粗的内容",
    "😀",
    "👍🏽",
    "e\u0301",
    "한국어",
    "  ",
    "end.",
    "(see",
    "ありがとう",
    "www/some/long/path",
  ];
  for (let draft = 0; draft < 600; draft++) {
    const source = some(3, () => `t${some(20, () => pick(PLAIN), pick([" ", " ", ""]))}`, "\n");
    const width = 3 + below(60);
    f.editor.setText(source);
    const rows = () =>
      f.editor
        .getVisualLayout(width)
        .rows.map(({ length, logicalLine, startCol, text }) => [logicalLine, startCol, length, text]);
    const shown = rows();
    f.rendered = false;
    assert.deepEqual(shown, rows(), JSON.stringify({ source, width }));
    f.rendered = true;
  }
});

const BLOCKS = [
  ["# Head", "### Sub **x**", "Title\n===", "text", "more\nlines of\ntext", "text with `code`", "1986. A year"],
  ["- a\n- b", "- a\n  - b\n    - c\n- d", "* star\n* more", "1. one\n2. two\n   - in two", "3) three\n4) four"],
  ["- [ ] - x", "- [ ] 1. x\n- [x] > y", "- [ ] # x", "- [ ] - [ ] x\n  - [ ] y"],
  ["- [ ] open\n- [x] done", "- a\n\n  text of a\n\n- b", "- a\nlazy", "- ```js\n  code\n  ```", "- a\n  > quoted"],
  ["> q\n> more", "> - in\n> - quote", "> > deep\n>\n> less", "> # Head", "> lazy\nline"],
  [
    "```js\nconst a;\n\n# no head\n```",
    "~~~\n```\n~~~",
    "    indented\n    code",
    "$$\nx^2\n$$",
    "$$ y $$",
    "\\[\nz\n\\]",
  ],
  ["| a | b |\n|---|---|\n| 1 | 2 |", "text\n| a | b |\n|---|---|", "---", "* * *", "<div>\n**raw**\n</div>"],
].flat();

/** The blocks of a text as Pi's Markdown reads them, each with the quotes and items that begin on its first line. */
function blocksOfPi(source) {
  const component = new tui.Markdown(source, 0, 0, plainTheme);
  component.render(80);
  const NAMES = { hr: "rule", latexBlock: "math", paragraph: "text" };
  const blocks = [];
  const walk = (tokens, leads) => {
    let first = true;
    for (const token of tokens.filter(({ type }) => type !== "space" && type !== "checkbox" && type !== "def")) {
      const own = first ? leads : [];
      first = false;
      if (token.type === "list")
        token.items.forEach((item, index) => walk(item.tokens, [...(index ? [] : own), "item"]));
      else if (token.type === "blockquote") walk(token.tokens, own);
      else blocks.push([...own, NAMES[token.type] ?? token.type].join(" "));
    }
  };
  walk(component.cachedTokens.deref()?.tokens ?? [], []);
  return blocks;
}

test("a draft is read as Pi reads it once it is sent", () => {
  const { pick, some } = randomly(6);
  for (let draft = 0; draft < 500; draft++) {
    const source = some(6, () => pick(BLOCKS), "\n\n");
    let before;
    const own = new Document(source.split("\n")).lines.flatMap(({ block, first, leads }, line) => {
      if (line !== first || block.kind === "blank") return [];
      // An empty line within indented code ends the block here, but not what it means.
      const goesOn = block.kind === "indented" && before === "indented";
      before = block.kind;
      if (goesOn) return [];
      const items = leads.filter(({ kind }) => kind === "item").map(() => "item");
      return [[...items, block.kind === "indented" ? "code" : block.kind].join(" ")];
    });
    assert.deepEqual(own, blocksOfPi(source), JSON.stringify(source));
  }
});
