import assert from "node:assert/strict";
import { test } from "node:test";
import { Document } from "../../src/input/document.ts";
import { draftOf } from "../support/drafts.mjs";

const read = (source, previous) => new Document(source.split("\n"), previous);
const kinds = (source) => read(source).lines.map(({ block }) => block.kind);

test("each line of a draft belongs to a block", () => {
  for (const [source, expected] of [
    ["# Head\ntext\n\nmore", ["heading", "text", "blank", "text"]],
    ["Title\n---\n---", ["heading", "heading", "rule"]],
    // A dash or two below a line are the start of a list or an option, not a heading.
    ["text\n-", ["text", "text"]],
    ["text\n--", ["text", "text"]],
    ["#tag\n#", ["text", "text"]],
    ["```js\n# code\n\n- code\n```\ntext", ["code", "code", "code", "code", "code", "text"]],
    ["~~~~\n~~~\n~~~~\ntext", ["code", "code", "code", "text"]],
    ["```\nnever closed", ["code", "code"]],
    ["`inline` ```x```", ["text"]],
    ["$$\nx\n\ny\n$$\ntext", ["math", "math", "math", "math", "math", "text"]],
    ["$$ x $$\n\\[ y \\]", ["math", "math"]],
    // The process id of a shell is no formula.
    ["$$ is the id\ntext", ["text", "text"]],
    ["text\n| a | b |\n|---|---|\n| 1 | 2 |\n\ntext", ["text", "table", "table", "table", "blank", "text"]],
    ["| a | b |\n|---|", ["text", "text"]],
    ["<div>\n# raw\n\ntext", ["html", "html", "html", "text"]],
    ["<!-- a\n\nb -->\ntext", ["html", "html", "html", "text"]],
    ["text <b>x</b>\n<b>", ["text", "text"]],
    ["    code\ntext\n    more", ["indented", "text", "text"]],
    ["[id]: ./a.png\ntext", ["definition", "text"]],
    ["/command\n# no heading", ["plain", "plain"]],
    ["!ls\n# no heading", ["plain", "plain"]],
    ["![a](b.png)", ["text"]],
  ])
    assert.deepEqual(kinds(source), expected, JSON.stringify(source));
});

test("items know their list, their parent and how far they go", () => {
  const { lines } = read("- a\n  - b\n\n    text of b\n  - c\n- d\nstill d\n\ntext\n- another list");
  const [a, b, , , c, d] = lines.map(({ item }) => item);
  assert.deepEqual([a.last, b.last, c.last, d.last], [4, 3, 4, 6]);
  assert.deepEqual([a.parent, b.parent, c.parent], [undefined, a, a]);
  assert.deepEqual(a.list, [a, d]);
  assert.deepEqual(b.list, [b, c]);
  assert.equal(lines[6].item, undefined, "a line from the margin is no place of the item");
  assert.equal(lines[9].item.list.length, 1);
  assert.equal(read("- a\n* b").lines[1].item.list.length, 1, "another sign begins another list");
  assert.equal(read("- > - a").lines[0].item.parent, undefined, "a quote stands between them");
});

test("a block that did not change stays the same object, wherever it moves", () => {
  const before = read("# Head\n\ntext **a**\n\n- one\n- two");
  const after = read("new\n\n# Head\n\ntext **b**\n\n- one\n- two", before);
  const block = (document, line) => document.lines[line].block;
  for (const [from, to] of [
    [0, 2],
    [4, 6],
    [5, 7],
  ])
    assert.equal(block(after, to), block(before, from));
  assert.notEqual(block(after, 4), block(before, 2));
  // What a link means depends on a definition anywhere in the draft, and nothing else does.
  const linked = read("[a][r]\n\nno link\n\n[r]: http://a.example\n\n[s]: http://s.example");
  const changed = read(linked.text.join("\n").replace("a.example", "b.example"), linked);
  assert.notEqual(block(changed, 0), block(linked, 0));
  for (const line of [2, 6]) assert.equal(block(changed, line), block(linked, line));
  assert.equal(block(read(`new\n\n${changed.text.join("\n")}`, changed), 2), block(changed, 0));
});

test("a paragraph is read however long it is, and only a line of data stays as it is written", () => {
  const bold = (document, line) =>
    document.lines[line].block.lines[line - document.lines[line].first].spans.some(({ styles }) =>
      styles.includes("bold"),
    );
  const lines = Array.from({ length: 300 }, (_, index) => `${index} **bold** ${"x".repeat(70)}`);
  const long = new Document(lines);
  assert.ok(lines.every((_, line) => bold(long, line)));
  assert.deepEqual(long.constructAt({ line: 250, col: 6 }), {
    from: { line: 250, col: 4 },
    to: { line: 250, col: 12 },
  });
  const pair = new Document([...lines.slice(0, 100), "**two", "lines** x"]);
  assert.ok(bold(pair, 100) && bold(pair, 101), "marks pair across lines");
  const data = new Document([`**a** ${"x".repeat(16_384)}`, "**b** x"]);
  assert.deepEqual([bold(data, 0), bold(data, 1)], [false, true]);
});

test("the spans of a line cover it without a gap, and only marks are shown as something else", () => {
  const source = [
    "## A **b _c_** ##",
    "> - [x] `d` and [e](http://f) \\* <http://g>",
    "| a | **b** |",
    "|:--|--:|",
    "$x$ ![h](i.png) ~~j~~ ~k~",
    "```js",
    "const l;",
    "```",
    "## ###",
  ].join("\n");
  const { lines, text } = read(source);
  lines.forEach(({ block, first }, index) => {
    let at = 0;
    for (const { from, to } of block.lines[index - first].spans) {
      assert.equal(from, at);
      at = to;
    }
    assert.equal(at, text[index].length);
  });
  const shown = (line) =>
    lines[line].block.lines[line - lines[line].first].spans
      .map(({ from, shown, to }) => (typeof shown === "string" ? shown : text[line].slice(from, to)))
      .join("");
  assert.equal(shown(0), "A b c");
  assert.equal(shown(1), "│ ☑ d and e * http://g");
  assert.equal(shown(4), "$x$ ![h](i.png) j ~k~");
});

test("code in a prompt names no link by accident", () => {
  const links = (source) =>
    read(source).lines[0].block.lines[0].spans.filter(({ shown, styles }) => styles.includes("link") || shown?.images);
  for (const source of ["arr[0][constructor] and ![a][toString]", "[x][__proto__]", "[y][valueOf]"])
    assert.deepEqual(links(source), [], source);
  assert.equal(links("[y][constructor]\n\n[constructor]: http://a.example").length, 1, "unless the draft says so");
});

test("the cursor opens the smallest construct that holds the character under it", () => {
  for (const [marked, open] of [
    ["a ‸**b** c", "**b**"],
    ["a **b‸** c", "**b**"],
    ["a **b**‸ c", "**b**"],
    ["a‸ **b**", undefined],
    ["**a _b‸_ c**", "_b_"],
    ["**a‸ _b_ c**", "**a _b_ c**"],
    // Marks directly around each other are one.
    ["**_a‸_**", "**_a_**"],
    ["[**a**‸](http://b)", "[**a**](http://b)"],
    ["**a**‸`b`", "`b`"],
    ["## A **b‸** c", "**b**"],
    ["## A‸ **b**", "## A **b**"],
    ["$x‸$ and $y$", "$x$"],
    ["- a‸", undefined],
    ["‸- a", "- "],
    ["- [ ‸] a", "- [ ] "],
    ["- ‸a", undefined],
    ["> ```\n>‸ a\n> ```", "> "],
    ["> ```\n> ‸a\n> ```", "```\n> a\n> ```"],
    ["**a\nb‸ c**", "**a\nb c**"],
    ["```js\na‸\n```", "```js\na\n```"],
    ["$$\nx‸\n$$", "$$\nx\n$$"],
    ["| **a‸** | b |\n|---|---|", "**a**"],
    ["a ****‸", undefined],
    ["[]‸(http://a)", undefined],
  ]) {
    const { col, line, lines } = draftOf(marked);
    const document = new Document(lines);
    const found = document.constructAt({ line, col });
    const first = document.lines[line].first;
    const covered =
      found &&
      lines
        .slice(first + found.from.line, first + found.to.line + 1)
        .map((text, index, all) =>
          text.slice(index ? 0 : found.from.col, index === all.length - 1 ? found.to.col : undefined),
        )
        .join("\n");
    assert.equal(covered, open, marked);
  }
});
