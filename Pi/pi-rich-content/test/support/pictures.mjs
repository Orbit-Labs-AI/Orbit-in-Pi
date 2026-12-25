import assert from "node:assert/strict";
import { MAX_PLACEHOLDER_DIMENSION, PLACEHOLDER, placeholderRows, placements } from "../../src/terminal/kitty-wire.ts";
import { tui } from "./host.mjs";

const PARTS = /(\x1b\[[\d;]*m|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\u{10eeee}\p{M}*)/u;
/** Kitty's marks and what they count, learned from a row that has them all. */
const MARKS = new Map(
  Array.from(
    placeholderRows(1, MAX_PLACEHOLDER_DIMENSION, 1)[0].matchAll(/\u{10eeee}\p{M}(\p{M})/gu),
    ([, mark], n) => [mark, n],
  ),
);

/** The RGB color of the text after a style, which names a picture; undefined for any other color. */
function colorAfter(style, color) {
  const codes = style.slice(2, -1).split(";").map(Number);
  for (let i = 0; i < codes.length; i++) {
    if (codes[i] === 0 || codes[i] === 39) color = undefined;
    if (codes[i] !== 38 && codes[i] !== 48) continue;
    const [mode, red, green, blue] = codes.slice(i + 1);
    if (codes[i] === 38) color = mode === 2 ? red * 2 ** 16 + green * 2 ** 8 + blue : undefined;
    i += mode === 2 ? 4 : 2;
  }
  return color;
}

/**
 * Checks that drawn rows show every picture as it was transmitted: each of its cells, once, and all of them in one
 * block. Returns the pictures in order, each with its size and data. Every cell tells where the corner of its picture is.
 * What finds the pictures of a row for copying, for clicks and for the terminal has to find the same ones.
 */
export function wholePictures(rows, writes) {
  const sizes = new Map();
  let last;
  for (const [, keys, data] of writes.join("").matchAll(/\x1b_G([^;\x1b]*);([^\x1b]*)\x1b\\/g)) {
    const { a, i, c, r } = Object.fromEntries(keys.split(",").map((pair) => pair.split("=")));
    if (a === "T") sizes.set(Number(i), (last = { columns: Number(c), rows: Number(r), data }));
    else if (!a) last.data += data;
  }
  const pictures = new Map();
  rows.forEach((line, y) => {
    const found = new Set();
    let x = 0;
    let color;
    for (const part of line.split(PARTS)) {
      if (part.startsWith("\x1b[")) color = colorAfter(part, color);
      else if (!part.startsWith(PLACEHOLDER)) x += part.startsWith("\x1b]") ? 0 : tui.visibleWidth(part);
      else {
        const [row, column, high, more] = Array.from(part.slice(PLACEHOLDER.length), (mark) => MARKS.get(mark));
        assert.ok(color !== undefined && high !== undefined && more === undefined, `${x},${y}: a cell of no picture`);
        const id = high * 2 ** 24 + color;
        const corner = `${id} ${x - column},${y - row}`;
        found.add(`${id} ${row} ${x - column}`);
        if (!pictures.has(corner)) pictures.set(corner, []);
        pictures.get(corner).push(`${column},${row}`);
        x++;
      }
    }
    const placed = Array.from(
      placements(line),
      ({ id, row, at }) => `${id} ${row} ${tui.visibleWidth(line.slice(0, at))}`,
    );
    assert.deepEqual(placed, [...found], `row ${y}: the pictures that are found`);
  });
  return Array.from(pictures, ([corner, cells]) => {
    const size = sizes.get(Number.parseInt(corner, 10)) ?? assert.fail(`picture ${corner} was never transmitted`);
    const all = Array.from({ length: size.rows }, (_, row) =>
      Array.from({ length: size.columns }, (_, column) => `${column},${row}`),
    ).flat();
    assert.deepEqual(cells, all, `picture ${corner}, ${size.columns} by ${size.rows}, is not in one piece`);
    return size;
  });
}
