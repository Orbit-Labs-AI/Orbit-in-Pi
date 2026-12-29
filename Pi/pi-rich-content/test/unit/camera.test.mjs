import assert from "node:assert/strict";
import { test } from "node:test";
import { visualViewport } from "../../src/pictures/visual-geometry.mjs";
import { Camera } from "../../src/viewer/camera.ts";

const near = (actual, expected, message) =>
  assert.ok(Math.abs(actual - expected) < 1e-8, `${message ?? ""} ${actual} != ${expected}`);
const AREA = { columns: 80, rows: 21 };
function camera(natural = { naturalWidth: 1600, naturalHeight: 1000 }) {
  let changes = 0;
  const made = new Camera(() => {
    changes++;
  });
  made.viewport = visualViewport(AREA.columns, AREA.rows, 8, 16);
  if (natural) made.adopt(natural);
  return Object.assign(made, { changes: () => changes });
}

test("zooming keeps the point under the pointer in place", () => {
  const c = camera();
  c.original();
  const before = c.view(),
    [x, y] = [30.5 / 80, 8.5 / 21];
  const point = (view) => [(x * view.widthPx - view.x) / view.scale, (y * view.heightPx - view.y) / view.scale];
  c.zoomTo(c.zoom * 1.25, x, y);
  const after = c.view();
  point(after).forEach((value, axis) => near(value, point(before)[axis]));
});

test("a picture that fits stays centered, a cropped one moves only as far as its edges", () => {
  const c = camera();
  assert.equal(c.cropped, false);
  c.pan(5, 5, AREA);
  assert.deepEqual([c.centerX, c.centerY, c.changes()], [0.5, 0.5, 0], "nothing to move at fit");
  c.original();
  assert.equal(c.cropped, true);
  for (let i = 0; i < 50; i++) c.pan(-1e100, -1e100, AREA);
  assert.deepEqual([c.view().x, c.view().y], [0, 0]);
  c.fit();
  assert.deepEqual([c.zoom, c.centerX, c.centerY], [1, 0.5, 0.5]);
});

test("zoom stays within its bounds whatever is asked for", () => {
  const c = camera();
  for (let i = 0; i < 100; i++) c.zoomTo(c.zoom * 1.25);
  assert.equal(c.zoom, 4096);
  for (let i = 0; i < 120; i++) c.zoomTo(c.zoom / 1.25);
  assert.equal(c.zoom, 0.25);
  assert.ok(Object.values(c.view()).every(Number.isFinite));
});

test("full size asked for before the picture's size is known is applied once it is", () => {
  const c = camera(null);
  assert.equal(c.original(), false);
  c.adopt({ naturalWidth: 1600, naturalHeight: 1000 });
  near(c.view().scale, 1);
});

test("in another window a picture that fits still fits, and one at full size stays at full size around the same point", () => {
  const c = camera();
  const [small, large] = [visualViewport(40, 21, 8, 16), visualViewport(300, 80, 14, 32)];
  c.fill(small, 1);
  assert.equal(c.zoom, 1);
  c.original();
  c.pan(-10, 0, AREA);
  const { centerX } = c;
  // The larger one has more pixels than a picture may take, so each stands for several of the screen.
  const density = large.widthPx / (300 * 14);
  c.fill(large, density);
  near(c.view().scale, density);
  c.fill(small, 1);
  near(c.view().scale, 1);
  assert.ok(Math.abs(c.centerX - centerX) < 0.3 && c.cropped);
  c.zoomTo(1.37);
  for (let frame = 0; frame < 50; frame++) c.fill(small, 1);
  assert.equal(c.zoom, 1.37, "another frame of the same window is no reason to draw anew");
});

test("full size means one picture pixel per screen pixel, also where the viewport has fewer pixels than the screen", () => {
  const c = camera();
  c.density = 0.5;
  c.original();
  near(c.view().scale, 0.5);
});
