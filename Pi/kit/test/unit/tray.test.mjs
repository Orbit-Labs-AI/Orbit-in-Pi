import assert from "node:assert/strict";
import test from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { layoutTray } from "../../src/tray/layout.ts";

const source = (rank, glyph, count, label) => ({
  rank,
  items: Array.from({ length: count }, (_, i) => ({
    key: `${rank}:${i}`,
    label: `${label} ${i}`,
    glyph,
    tone: "accent",
    ...(rank === 2 ? { since: 0 } : {}),
    open: () => i,
  })),
  list: () => "all",
});

test("tasks, swarm and artifact always fit, and every hidden task is one tap away", () => {
  const page = source(0, "▣", 1, "季度报告 2026");
  const swarm = source(1, "◆", 1, "Review 3/5");
  for (const count of [1, 3, 14, 125]) {
    const tasks = source(2, "●", count, "单元测试·編輯 e\u0301");
    for (let columns = 24; columns <= 120; columns++) {
      const cells = layoutTray([swarm, page, tasks], columns - 2, 125_000);
      assert.equal(cells.at(-1).glyph, "▣");
      assert.equal(cells.at(-2).glyph, "◆");
      assert.equal(cells[0].glyph, "●");
      assert.ok(cells.reduce((n, c) => n + visibleWidth(c.text) + 2, 2) <= columns);
      const shown = cells.filter((c) => c.glyph === "●");
      const overflow = cells.find((c) => c.text.startsWith("+"));
      assert.equal(shown.length + Number(overflow?.text ?? 0), count);
      if (overflow) assert.equal(overflow.open(), "all");
      assert.deepEqual(
        shown.map((c) => c.open()),
        shown.map((_, i) => i),
      );
    }
  }
  assert.deepEqual(layoutTray([], 80, 0), []);
  assert.deepEqual(layoutTray([page], 1, 0), []);
});

test("free columns finish the artifact title, and a long duration never forces repeated nameless dots", () => {
  const tasks = source(2, "●", 14, "check");
  const page = source(0, "▣", 1, "Quarterly report");
  assert.equal(layoutTray([tasks, page], 38, 0).at(-1).text, "▣ Quarterly report 0");
  const narrow = layoutTray([tasks, page], 22, 1000 * 60_000);
  assert.equal(narrow.length, 3);
  assert.match(narrow[0].text, /● che/);
  assert.match(narrow[2].text, /▣ Qua/);
});

test("labels shrink before an item is lost, and the time since the start takes few columns", () => {
  const tasks = source(2, "●", 3, "npm run test:");
  assert.deepEqual(
    layoutTray([tasks], 48, 59_999).map((c) => c.text),
    ["● npm ru…st: 0", "● npm ru…st: 1", "● npm ru…st: 2"],
    "names that begin alike differ at the end",
  );
  const minute = 60_000;
  for (const [passed, shown] of [
    [2.9 * minute, "2m"],
    [59.9 * minute, "59m"],
    [60 * minute, "1h"],
    [23.9 * 60 * minute, "23h"],
    [24 * 60 * minute, "1d"],
    [90 * 24 * 60 * minute, "90d"],
  ])
    assert.ok(layoutTray([tasks], 100, passed)[0].text.endsWith(`0 ${shown}`), shown);
});
