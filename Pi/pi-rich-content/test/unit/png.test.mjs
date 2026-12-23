import assert from "node:assert/strict";
import { test } from "node:test";
import { topOfPng } from "../../src/browser/png.ts";
import { png as picture, noisePng, pixelsOfFrame } from "../support/visual-fixtures.mjs";

const size = (base64) => {
  const bytes = Buffer.from(base64, "base64");
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
};
const pixels = (base64, width, height) =>
  Buffer.from(pixelsOfFrame({ data: base64, widthPx: width, heightPx: height }));

test("a PNG is cut where the rest only repeats its last row, and never above the rows asked for", () => {
  const whole = Buffer.from(
    picture(64, 48, '<circle cx="30" cy="20" r="18" fill="teal"/><rect y="30" width="64" height="18" fill="orange"/>'),
  ).toString("base64");
  for (const [rows, end] of [
    [20, 31],
    [31, 31],
    [44, 44],
  ]) {
    const top = topOfPng(whole, rows);
    assert.deepEqual(size(top), [64, end]);
    assert.deepEqual(pixels(top, 64, end), pixels(whole, 64, 48).subarray(0, 64 * end * 4));
  }
});

test("a cut that would lose something, or not shorten the picture, leaves it as it is", () => {
  const whole = noisePng(16, 10).toString("base64");
  for (const rows of [0, 5, 10, 11]) assert.equal(topOfPng(whole, rows), whole);
});
