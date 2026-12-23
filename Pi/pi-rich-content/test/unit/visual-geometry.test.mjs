import assert from "node:assert/strict";
import { test } from "node:test";
import { cameraGeometry, visualViewport } from "../../src/pictures/visual-geometry.mjs";

const near = (actual, expected, epsilon = 1e-8) =>
  assert.ok(Math.abs(actual - expected) <= epsilon * Math.max(1, Math.abs(expected)), `${actual} != ${expected}`);

function bounded(view) {
  const width = view.naturalWidth * view.scale,
    height = view.naturalHeight * view.scale;
  assert.ok(view.zoom >= 0.25 && view.zoom <= 4096);
  for (const [size, available, offset, center] of [
    [width, view.widthPx, view.x, view.centerX],
    [height, view.heightPx, view.y, view.centerY],
  ]) {
    if (size <= available) {
      near(offset, (available - size) / 2);
      near(center, 0.5);
    } else {
      assert.ok(
        offset <= 1e-8 && offset >= available - size - 1e-8,
        "panning never exposes blank outside an oversized source",
      );
      near(center, (available / 2 - offset) / size);
    }
  }
}

test("full fit includes all edges of wide, tall and small sources without a cropped thumbnail camera", () => {
  for (const [width, height] of [
    [1, 1],
    [4000, 40],
    [40, 4000],
    [800, 600],
    [10_000_000, 1],
  ]) {
    for (const [columns, rows] of [
      [1, 1],
      [80, 20],
      [240, 100],
      [5000, 5000],
    ]) {
      const viewport = visualViewport(columns, rows, 9, 18);
      const view = cameraGeometry(width, height, viewport.widthPx, viewport.heightPx);
      bounded(view);
      assert.ok(view.x >= -1e-8 && view.y >= -1e-8);
      assert.ok(view.x + width * view.scale <= view.widthPx + 1e-8);
      assert.ok(view.y + height * view.scale <= view.heightPx + 1e-8);
      near(Math.min(view.x, view.y), 0);
    }
  }
});

test("relative zoom, original 1:1, extreme pan and fit reset use complete natural geometry", () => {
  const fit = cameraGeometry(4000, 3000, 800, 400);
  near(fit.fit, 400 / 3000);
  const original = cameraGeometry(4000, 3000, 800, 400, 1 / fit.fit);
  near(original.scale, 1);
  const below = cameraGeometry(4000, 3000, 800, 400, -1e20, -1e20, 1e20);
  assert.equal(below.zoom, 0.25);
  bounded(below);
  const above = cameraGeometry(4000, 3000, 800, 400, 1e20, 1e20, -1e20);
  assert.equal(above.zoom, 4096);
  bounded(above);
  near(above.x, 800 - 4000 * above.scale);
  near(above.y, 0);
  const reset = cameraGeometry(4000, 3000, 800, 400, 1, above.centerX, above.centerY);
  assert.deepEqual(reset, fit);
});

test("a viewport has the proportions of its cells within 4096 pixels a side and four million in all, however large the screen", () => {
  assert.deepEqual(visualViewport(80, 20, 9, 18), { columns: 80, rows: 20, widthPx: 720, heightPx: 360 });
  assert.deepEqual(visualViewport(64, 20, 1, 2), { columns: 64, rows: 20, widthPx: 64, heightPx: 40 });
  assert.deepEqual(visualViewport(80.9, 20.8, 9, 18), visualViewport(80, 20, 9, 18));
  for (const [columns, rows] of [
    [1, 1],
    [10, 100],
    [240, 100],
    [430, 84],
    [190, 110],
  ]) {
    for (const [cw, ch] of [
      [9, 18],
      [256, 256],
      [40, 4000],
      [1e9, 1e9],
    ]) {
      const view = visualViewport(columns, rows, cw, ch);
      assert.deepEqual([view.columns, view.rows], [columns, rows]);
      assert.ok(view.widthPx <= 4096 && view.heightPx <= 4096 && view.widthPx * view.heightPx <= 4_000_000);
      const densityX = view.widthPx / (view.columns * Math.min(256, cw));
      const densityY = view.heightPx / (view.rows * Math.min(256, ch));
      assert.ok(
        Math.abs(densityX - densityY) <= 1 / (view.columns * Math.min(256, cw)) + 1 / (view.rows * Math.min(256, ch)),
      );
    }
  }
});

test("bounded deterministic camera grid stays finite across fit, zoom and resize extremes", () => {
  for (const zoom of [0.25, 1, 1.25, 100, 4096])
    for (const x of [-1000, 0, 0.5, 1, 1000])
      for (const y of [-1000, 0.5, 1000]) {
        for (const [w, h] of [
          [1, 4096],
          [2048, 1024],
          [4096, 1],
        ]) {
          const view = cameraGeometry(12345, 6789, w, h, zoom, x, y);
          assert.ok(Object.values(view).every(Number.isFinite));
          bounded(view);
          assert.deepEqual(
            cameraGeometry(12345, 6789, w, h, zoom, view.centerX, view.centerY),
            view,
            "clamped cameras are stable request keys",
          );
        }
      }
});

test("invalid or excessive viewport inputs fail rather than yielding unbounded allocations", () => {
  for (const args of [
    [0, 1, 1, 1],
    [1, 0, 1, 1],
    [1, 1, 0, 1],
    [1, 1, 1, 0],
    [10_000_001, 1, 1, 1],
    [1, 1, 4097, 1],
    [1, 1, 2001, 2000],
    [1, 1, 1.5, 2],
    [1, 1, 1, 1, NaN],
    [1, 1, 1, 1, 1, Infinity],
  ]) {
    assert.throws(() => cameraGeometry(...args), /Invalid visual viewport/);
  }
  for (const args of [
    [0, 1, 1, 1],
    [1, 0, 1, 1],
    [1, 1, 0, 1],
    [1, 1, 1, -1],
    [NaN, 1, 1, 1],
    [1, Infinity, 1, 1],
  ]) {
    assert.throws(() => visualViewport(...args), /Invalid visual cells/);
  }
});
