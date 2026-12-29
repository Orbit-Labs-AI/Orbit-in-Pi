import assert from "node:assert/strict";
import { test } from "node:test";
import { BlockSet } from "../../src/documents/page/block-set.mjs";
import { RowBlocks } from "../../src/documents/page/row-blocks.mjs";

/**
 * A document as paths: "1" is a section, "1.2" its second paragraph. A point is the path that lies there: that of a section
 * is the space around what is in it.
 */
const tree = (...paths) => {
  const parentOf = (path) => path.split(".").slice(0, -1).join(".") || undefined;
  const siblings = (path) => paths.filter((other) => parentOf(other) === parentOf(path));
  const holds = (outer, inner) => inner.startsWith(outer + ".");
  return {
    at: (point) => paths.find((path) => path === point),
    spot: (point) => paths.find((path) => path === point && !paths.some((other) => holds(path, other))),
    step(path, way) {
      if (way === "left") return parentOf(path);
      if (way === "right") return paths.find((other) => parentOf(other) === path);
      const all = siblings(path);
      return all[all.indexOf(path) + (way === "up" ? -1 : 1)];
    },
    span(from, to) {
      const depth = from.split(".").findIndex((part, i) => part !== to.split(".")[i]) + 1;
      const [a, b] = [from, to].map((path) => path.split(".").slice(0, depth).join("."));
      const all = siblings(a);
      const [first, last] = [all.indexOf(a), all.indexOf(b)].sort((x, y) => x - y);
      return all.slice(first, last + 1);
    },
    key: (path) => path,
    holds,
  };
};
const BOOK = ["1", "1.1", "1.2", "1.3", "2", "2.1", "2.2", "3"];
const book = () => new BlockSet(tree(...BOOK));
const chosen = (set) => set.chosen.map(({ block }) => block);
const click = (set, point) => {
  set.press(point);
  set.release(point);
};
const drag = (set, ...points) => {
  set.press(points[0]);
  for (const point of points.slice(1)) set.drag(point);
  set.release(points.at(-1));
};

test("each click chooses one more block, and a second one takes it back", () => {
  const set = book();
  for (const point of ["2.1", "1.2", "3"]) click(set, point);
  assert.deepEqual(chosen(set), ["2.1", "1.2", "3"], "in the order of the clicks");
  click(set, "1.2");
  assert.deepEqual(chosen(set), ["2.1", "3"]);
  click(set, undefined);
  assert.deepEqual(chosen(set), ["2.1", "3"], "a click on nothing changes nothing");
  set.clear();
  assert.deepEqual(chosen(set), []);
});

test("a drag takes the blocks between, whichever way it goes, and only those where it ends", () => {
  const set = book();
  click(set, "3");
  drag(set, "1.3", "1.2", "1.1", "1.2");
  assert.deepEqual(chosen(set), ["3", "1.2", "1.3"], "in the order one reads them, behind what was there");
  drag(set, "1.1", "2.1");
  assert.deepEqual(chosen(set), ["3", "1", "2"], "over the end of a section it takes sections");
  set.clear();
  drag(set, "1.1", "1", "1.2");
  assert.deepEqual(chosen(set), ["1.1", "1.2"], "the space around the blocks says nothing");
});

test("a drag that begins on a chosen block takes back what it crosses", () => {
  const set = book();
  drag(set, "1.1", "1.3");
  drag(set, "1.3", "1.2");
  assert.deepEqual(chosen(set), ["1.1"]);
});

test("a whole takes the place of its parts, and a part chosen with the keys the place of its whole", () => {
  const set = book();
  click(set, "1.1");
  click(set, "2.2");
  click(set, "1");
  assert.deepEqual(chosen(set), ["2.2", "1"]);
  set.hover("1.3");
  assert.equal(set.cursor, "1", "a pointer inside a chosen block is on that block");
  assert.ok(set.move("right") && set.move("down"));
  assert.equal(set.cursor, "1.2");
  set.toggle();
  assert.deepEqual(chosen(set), ["2.2", "1.2"]);
  click(set, "1.2");
  assert.deepEqual(chosen(set), ["2.2"]);
});

test("the keys lead out of a block, back inside where one came from, and to its neighbors", () => {
  const set = book();
  assert.equal(set.move("down"), false, "nowhere to begin yet");
  set.hover("1.3");
  assert.equal(set.move("down"), false);
  set.move("left");
  assert.equal(set.cursor, "1");
  set.move("right");
  assert.equal(set.cursor, "1.3", "not to the first one");
  set.move("left");
  set.move("down");
  set.move("right");
  assert.equal(set.cursor, "2.1");
  set.hover(undefined);
  assert.equal(set.cursor, undefined);
  set.move("down");
  assert.equal(set.cursor, "2.2", "the keys go on where the pointer was last");
});

test("Shift with an arrow extends and shrinks what is chosen, beside what was", () => {
  const set = book();
  click(set, "3");
  set.hover("1.1");
  set.toggle();
  for (const way of ["down", "down", "up"]) set.move(way, true);
  assert.deepEqual(chosen(set), ["3", "1.1", "1.2"]);
  set.move("left", true);
  assert.deepEqual(chosen(set), ["3", "1"]);
  set.move("right", true);
  assert.deepEqual(chosen(set), ["3", "1.1", "1.2"]);
  set.move("up");
  set.move("down", true);
  assert.deepEqual(chosen(set), ["3", "1.1", "1.2"], "a step without Shift begins anew");
});

test("a drag that is broken off, or whose end never came, leaves what was chosen before", () => {
  const set = book();
  click(set, "3");
  const [entry] = set.chosen;
  set.press("1.1");
  set.drag("1.3");
  assert.equal(set.cancel(), true);
  assert.equal(set.cancel(), false);
  assert.deepEqual(chosen(set), ["3"]);
  set.press("1.1");
  set.drag("1.2");
  click(set, "2.1");
  assert.deepEqual(chosen(set), ["3", "2.1"]);
  assert.equal(set.chosen[0], entry, "its entry is the same one, with all that is known about it");
});

test("what was chosen in one view of a document stays chosen while another one is in front", () => {
  const set = book();
  click(set, "1.1");
  const other = tree("1.1", "4");
  set.look(other);
  assert.equal(set.cursor, undefined);
  click(set, "1.1");
  assert.deepEqual(
    set.chosen.map(({ block, view }) => [block, view === other]),
    [
      ["1.1", false],
      ["1.1", true],
    ],
  );
});

const CODE = `import x from "y";

function first() {
  if (a) {
    b();
  }

  return c;
}

const second = 2;`.split("\n");
/** The rows of a text with the folds the reader finds, and a point is the index of a row. */
const listOf = (lines, folds, offset = 0) => ({
  offset,
  rows: lines.map((text, i) => ({ text, end: folds[i] })),
  rowAt: (point) => point,
});

test("a click takes one line out of those that were dragged over, and no line is chosen twice", () => {
  const set = new BlockSet(new RowBlocks(listOf(CODE, { 2: 7, 3: 4 })));
  const lines = () => set.chosen.map(({ block: { first, last } }) => [first + 1, last + 1]);
  drag(set, 4, 10);
  const [entry] = set.chosen;
  click(set, 7);
  assert.deepEqual(lines(), [
    [5, 7],
    [9, 11],
  ]);
  assert.notEqual(set.chosen[0], entry);
  const [, untouched] = set.chosen;
  drag(set, 5, 2);
  assert.deepEqual(lines(), [
    [7, 7],
    [9, 11],
  ]);
  assert.equal(set.chosen[1], untouched);
  drag(set, 0, 9);
  assert.deepEqual(lines(), [
    [9, 11],
    [1, 8],
  ]);
  click(set, 2);
  assert.deepEqual(lines(), [
    [9, 11],
    [1, 2],
    [4, 8],
  ]);
  set.clear();
  click(set, 2);
  click(set, 2);
  assert.deepEqual(lines(), [], "the line that stands for all of them takes all of them back");
});

test("a line stands for what is folded under it, up to the bracket that closes it", () => {
  const blocks = new RowBlocks(listOf(CODE, { 2: 7, 3: 4 }, 100));
  const set = new BlockSet(blocks);
  const lines = () => set.chosen.map(({ block: { first, last } }) => [first - 99, last - 99]);
  click(set, 2);
  assert.deepEqual(lines(), [[3, 9]], "a function with its closing line, in the numbers of the file");
  click(set, 2);
  click(set, 0);
  click(set, 1);
  assert.deepEqual(lines(), [[1, 1]], "an empty line is nothing");
  set.clear();
  drag(set, 4, 1, 0);
  assert.deepEqual(lines(), [[1, 5]], "a drag takes lines, as one block");
  drag(set, 3, 4);
  assert.deepEqual(lines(), [[1, 3]], "also from a line that stands for more");
  set.clear();
  set.hover(4);
  for (const expected of [
    [4, 6],
    [3, 9],
    [1, 11],
  ]) {
    assert.ok(set.move("left"));
    assert.deepEqual(blocks.key(set.cursor), expected.map((line) => line + 99).join("-"));
  }
  assert.equal(set.move("left"), false);
  for (const line of ["102-108", "103-105", "104-104"]) {
    set.move("right");
    assert.equal(blocks.key(set.cursor), line);
  }
  set.move("down");
  set.move("down");
  assert.equal(blocks.key(set.cursor), "107-107", "to the next line that says something");
});
