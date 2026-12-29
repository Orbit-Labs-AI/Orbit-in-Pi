import assert from "node:assert/strict";
import { test } from "node:test";
import { BlockSet } from "../../src/documents/page/block-set.mjs";
import { PageBlocks } from "../../src/documents/page/page-blocks.mjs";

/** Pages with a paragraph for each text; one that was never drawn is undefined. */
const pagesOf = (...pages) => ({
  unit: "page",
  count: pages.length,
  isKnown: (page) => pages[page] !== undefined,
  itemsOf: (page) => (pages[page] ?? []).map((text) => ({ box: [0, 0, 1, 1], kind: "paragraph", text })),
});

test("a run over several pages names them, and says which text is missing", () => {
  const blocks = new PageBlocks(pagesOf(["One", "Two"], undefined, ["Three", "Four"]));
  const at = (page, item) => ({ from: [page, item], to: [page, item] });
  const [run] = blocks.span(at(2, 0), at(0, 1));
  assert.deepEqual(run, { from: [0, 1], to: [2, 0] });
  const { text, what } = blocks.quote(run);
  assert.equal(what, "pages 1–3, 2 paragraphs");
  assert.equal(text, "Two\n\nThree\n\n[page 2 was not drawn yet: its text is missing here]");
  assert.deepEqual(blocks.without(run, at(0, 1)), [{ from: [1, 0], to: [2, 0] }]);
});

test("the keys go from the last paragraph of a page to the next page, also to one that is not drawn yet", () => {
  const set = new BlockSet(new PageBlocks(pagesOf(["One"], ["Two"], undefined)));
  set.goTo({ from: [0, 0], to: [0, 0] });
  const names = [];
  for (const way of ["down", "down", "left", "up", "right"]) {
    set.move(way);
    names.push(set.view.name(set.cursor));
  }
  assert.deepEqual(names, ["page 2 · paragraph", "page 3", "page 3", "page 2", "page 2 · paragraph"]);
});

/** A page of 1000 × 1000 pixels: a title, a short line, and a table whose words fill only a part of its cells. */
const printed = [
  { box: [0.1, 0.1, 0.5, 0.13], kind: "paragraph", text: "Regions" },
  { box: [0.1, 0.2, 0.3, 0.22], kind: "paragraph", text: "A short line" },
  ...[
    ["Region", 0.1, 0.16, "Q1", 0.32, 0.34, "Q2", 0.52, 0.54],
    ["North", 0.1, 0.15, "4.3", 0.46, 0.49, "5.1", 0.66, 0.69],
    ["West", 0.1, 0.14, "3.1", 0.46, 0.49, "", 0, 0],
  ].flatMap((row, y) =>
    [0, 3, 6]
      .filter((at) => row[at])
      .map((at) => ({
        box: [row[at + 1], 0.3 + y * 0.03, row[at + 2], 0.31 + y * 0.03],
        cell: [4, y, at / 3],
        kind: "paragraph",
        text: row[at],
      })),
  ),
];
printed.push(
  { box: [0.6, 0.6, 0.78, 0.63], kind: "paragraph", text: "Left" },
  { box: [0.6, 0.66, 0.78, 0.7], kind: "paragraph", text: "Left below" },
  { box: [0.82, 0.6, 0.98, 0.7], kind: "paragraph", text: "Right" },
);
const paper = (unit, items) => ({
  unit,
  count: 1,
  elementOf: () => ({ getBoundingClientRect: () => ({ height: 1000, left: 0, top: 0, width: 1000 }) }),
  isKnown: () => true,
  itemsOf: () => items,
  pageAt: () => 0,
});

test("a click beside words means their paragraph or cell; only the margins of a page mean all of it", () => {
  const blocks = new PageBlocks(paper("page", printed));
  const words = (x, y) => {
    const { from, to } = blocks.at({ x, y });
    return from[1] < 0
      ? "the page"
      : printed
          .slice(from[1], to[1] + 1)
          .map(({ text }) => text)
          .join();
  };
  assert.equal(words(670, 335), "5.1", "on the words");
  assert.equal(words(530, 335), "5.1", "in the empty part of its cell, below a title that is nearer");
  assert.equal(words(350, 338), "4.3");
  assert.equal(words(530, 365), "3.1", "an empty cell has nothing to quote: the one beside it");
  assert.equal(words(450, 210), "A short line", "right of a short line");
  assert.equal(words(200, 160), "Regions", "between two paragraphs the nearer one");
  assert.equal(words(700, 640), "Left", "in the gap of a column, although the other one has words at that height");
  assert.equal(words(50, 335), "the page");
  assert.equal(words(400, 900), "the page");
});

test("what is empty on a slide means the slide", () => {
  const blocks = new PageBlocks(paper("slide", printed));
  assert.deepEqual(blocks.at({ x: 450, y: 210 }), { from: [0, -1], to: [0, Infinity] });
  assert.deepEqual(blocks.at({ x: 305, y: 210 }), { from: [0, 1], to: [0, 1] }, "a hair beside a shape still means it");
});
