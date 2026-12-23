import assert from "node:assert/strict";
import { test } from "node:test";
import { createVisualPainter } from "../../src/pictures/visual-painter.ts";
import { KittyTransport } from "../../src/terminal/kitty.ts";
import { tui } from "../support/host.mjs";
import {
  capabilities,
  deletions,
  frame,
  PLACEHOLDER as placeholder,
  PNG,
  settle,
  thumbnail,
  uploads,
} from "../support/viewer.mjs";

for (const [placeholders, expected] of [
  [true, "kitty"],
  [false, "ansi"],
]) {
  test("the painter only uses the supplied " + expected + " capability", async (t) => {
    capabilities(t);
    const writes = [];
    const painter = createVisualPainter(tui, {
      enabled: () => true,
      images: () => true,
      placeholders: () => placeholders,
      sequence: (text) => writes.push(text),
    });
    t.after(() => painter.dispose());
    assert.equal(painter.mode(), expected);
    const result = painter.paint(frame({ widthPx: 80, heightPx: 40 }), "example", 10, 4);
    assert.ok(result.length <= 4 && result.every((line) => tui.visibleWidth(line) <= 10));
    assert.equal(result.join("").includes(placeholder), placeholders);
    await settle();
    assert.equal(uploads(writes).length, Number(placeholders));
  });
}

test("disabled images/enabled flag cancel queued uploads and delete only owned pixels", async (t) => {
  capabilities(t);
  let images = false,
    enabled = true;
  const writes = [],
    painter = createVisualPainter(tui, {
      enabled: () => enabled,
      images: () => images,
      placeholders: () => tui.getCapabilities().images === "kitty",
      sequence: (text) => writes.push(text),
    });
  t.after(() => painter.dispose());
  const value = frame({ widthPx: 1, heightPx: 1 });
  assert.equal(painter.mode(), "off");
  assert.equal(painter.paint(value, "off", 1, 1), undefined);
  await settle();
  assert.deepEqual(writes, []);
  images = true;
  painter.paint(value, "queued", 1, 1);
  images = false;
  assert.equal(painter.mode(), "off");
  await settle();
  assert.equal(uploads(writes).length, 0);
  images = true;
  painter.paint(value, "on", 1, 1);
  await settle();
  const id = uploads(writes)[0];
  enabled = false;
  assert.equal(painter.mode(), "off");
  assert.ok(deletions(writes).includes(id));
  assert.doesNotMatch(writes.join(""), /a=d,d=A/);
});

test("ANSI painter fits all thumbnail edges, never enlarges pixels, and bounds invalid input", (t) => {
  capabilities(t, null);
  const painter = createVisualPainter(tui, {
    enabled: () => true,
    images: () => true,
    placeholders: () => tui.getCapabilities().images === "kitty",
  });
  t.after(() => painter.dispose());
  const value = { ...frame({ widthPx: 640, heightPx: 400 }), thumbnail: thumbnail(64, 40) };
  let lines = painter.paint(value, "a", 240, 100);
  assert.equal(lines.length, 20);
  assert.ok(lines.every((line) => tui.visibleWidth(line) === 64));
  lines = painter.paint(value, "b", 8, 2);
  assert.equal(lines.length, 2);
  assert.ok(lines.every((line) => tui.visibleWidth(line) <= 8));
  value.thumbnail = thumbnail(1, 1);
  lines = painter.paint(value, "c", 240, 100);
  assert.equal(lines.length, 1);
  assert.equal(tui.visibleWidth(lines[0]), 1);
  value.thumbnail = thumbnail(65, 41);
  assert.equal(painter.paint(value, "bad", 10, 5), undefined);
  for (const [columns, rows] of [
    [0, 1],
    [1, 0],
    [NaN, 1],
    [1, Infinity],
    [1.1, 1],
  ])
    assert.equal(painter.paint(value, "bad-cells", columns, rows), undefined);
});

test("inline pictures keep their IDs; transient churn retains one frame and independent owners survive", async (t) => {
  capabilities(t);
  const inlineWrites = [],
    viewerWrites = [],
    otherWrites = [];
  const inline = createVisualPainter(tui, {
    enabled: () => true,
    images: () => true,
    placeholders: () => tui.getCapabilities().images === "kitty",
    sequence: (value) => inlineWrites.push(value),
  });
  const viewer = createVisualPainter(tui, {
    enabled: () => true,
    images: () => true,
    placeholders: () => tui.getCapabilities().images === "kitty",
    transient: true,
    sequence: (value) => viewerWrites.push(value),
  });
  const math = new KittyTransport({ enabled: () => true, write: (value) => otherWrites.push(value) });
  t.after(() => {
    inline.dispose();
    viewer.dispose();
    math.dispose();
  });
  const value = frame({ widthPx: 1, heightPx: 1 });
  math.transmit(math.id("independent-math-or-input"), PNG, 1, 1);
  const first = inline.paint(value, "inline-0", 1, 1);
  for (let i = 1; i < 128; i++) inline.paint(value, `inline-${i}`, 1, 1);
  assert.deepEqual(inline.paint(value, "inline-0", 1, 1), first, "offscreen cells retain their IDs");
  assert.equal(deletions(inlineWrites).length, 0);
  await settle();
  assert.equal(uploads(inlineWrites).length, 128);
  assert.ok(inline.paint(value, "one more", 1, 1).join("").includes(placeholder), "a new picture is never refused");
  for (let i = 0; i < 160; i++) {
    viewer.paint(value, `camera-${i}`, 1, 1);
    await settle();
  }
  assert.equal(
    new Set(uploads(viewerWrites)).size,
    160,
    "transient replacement does not exhaust the retained-image budget",
  );
  assert.equal(deletions(viewerWrites).length, 159);
  const current = viewer.paint(value, "camera-159", 1, 1);
  await settle();
  assert.equal(uploads(viewerWrites).length, 160);
  assert.ok(current[0].includes(placeholder));
  assert.equal(deletions(inlineWrites).length, 0);
  assert.equal(math.status().images, 1);
  const all = [...uploads(inlineWrites), ...uploads(viewerWrites), ...uploads(otherWrites)];
  assert.equal(new Set(all).size, all.length, "ownership namespaces do not alias");
  viewer.clear();
  assert.equal(deletions(viewerWrites).length, 160);
  assert.equal(math.status().images, 1);
  assert.equal(deletions(inlineWrites).length, 0);
  inline.clear();
  assert.equal(deletions(inlineWrites).length, 129);
});

test("pending transient replacement/reset cannot upload stale camera bytes", async (t) => {
  capabilities(t);
  const writes = [],
    painter = createVisualPainter(tui, {
      enabled: () => true,
      images: () => true,
      placeholders: () => tui.getCapabilities().images === "kitty",
      transient: true,
      sequence: (value) => writes.push(value),
    });
  t.after(() => painter.dispose());
  const value = frame({ widthPx: 1, heightPx: 1 });
  painter.paint(value, "old", 1, 1);
  painter.paint(value, "new", 1, 1);
  await settle();
  assert.equal(uploads(writes).length, 1);
  const first = uploads(writes)[0];
  painter.paint(value, "new", 2, 1);
  await settle();
  assert.equal(uploads(writes).length, 2);
  assert.ok(deletions(writes).includes(first));
  painter.paint(value, "never-upload", 1, 1);
  painter.dispose();
  await settle();
  assert.equal(uploads(writes).length, 2);
});
