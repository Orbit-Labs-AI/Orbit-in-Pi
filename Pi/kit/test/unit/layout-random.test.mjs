import assert from "node:assert/strict";
import test from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { cellWidth } from "../../src/layout/cells.ts";
import { List } from "../../src/layout/list.ts";
import { Reader } from "../../src/layout/reader.ts";
import { panelOf } from "../support/layout.mjs";

const WORDS = [
  "build",
  "测试",
  "工程师👩‍💻",
  "/a/long/path/without/a/blank/in/it.ts",
  "🇨🇳",
  "同步文档并检查链接，",
  "（注）",
  "한국어",
  "กำลัง",
  "👍🏽",
  "\t",
  "\n",
  "\x1b[31mred\x1b[0m",
  "\x1b]2;title\x07",
  "\u202e",
  "",
];
const MOVES = "up down pageUp pageDown home end enter right left space ? backspace";
const KEYS = `${MOVES} tab shift+tab escape q / 1 9 r 测`.split(" ");

/** Numbers that look random and are the same in every run. */
function dice(seed) {
  let state = seed;
  const below = (limit) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return Math.floor((state / 2147483648) * limit);
  };
  const pick = (list) => list[below(list.length)];
  const text = (most) => Array.from({ length: below(most) }, () => pick(WORDS)).join(pick([" ", ""]));
  return { below, pick, text };
}

function anyPanel({ below, pick, text }) {
  const items = Array.from({ length: below(pick([2, 12, 200])) }, (_, i) => ({
    id: `id${i}`,
    name: text(12),
    about: text(60),
  }));
  const shown = {
    title: text(9),
    body: text(300),
    head: pick([undefined, [text(6), text(6)]]),
    live: pick([true, false]),
  };
  const actions = ["r", "ctrl+x", "1"].map((key) => ({
    key,
    label: text(4),
    rank: pick([undefined, 1, 2]),
    afterReading: pick([true, false]),
    run() {},
  }));
  const read = () => ({ ...shown, actions });
  const options = {
    title: text(5),
    items: () => items,
    id: ({ id }) => id,
    empty: text(9),
    find: pick([true, false]),
    intro: pick([undefined, text(50)]),
    note: pick([undefined, ({ about }) => about]),
    actions: () => actions,
    detail: pick([undefined, read]),
    choose: pick([undefined, { label: text(3), run() {} }]),
    columns: [
      { head: "", cell: () => "●" },
      { head: text(3), min: 4 + below(20), lines: pick([undefined, 2, Infinity]), cell: ({ name }) => name },
      { head: "Size", align: "right", cell: ({ name }) => String(name.length) },
      { head: "", fill: 20, min: 4, rank: 2, cell: (_item, width) => "█".repeat(width) },
      { head: text(2), min: 5, rank: 1, cell: ({ about }) => about },
    ].slice(below(2), 2 + below(4)),
  };
  const list = (panel) => new List(panel, options);
  const change = () => {
    shown.body += `\n${text(20)}`;
    if (pick([true, false])) items.unshift({ id: `new${items.length}${text(3)}`, name: text(9), about: text(9) });
    else items.splice(below(items.length), 1 + below(3));
  };
  return { change, ...panelOf(pick([true, false]) ? list : () => new Reader(read)) };
}

test("whatever is in a panel and whatever is done to it, its frame fits, is safe to draw, and has a way out", () => {
  for (let seed = 1; seed <= 120; seed++) {
    const { below, pick, text } = dice(seed);
    const { panel, record, press, change } = anyPanel({ below, pick, text });
    let [columns, rows] = [32 + below(120), 10 + below(50)];
    for (let step = 0; step < 40 && !record.closed.length; step++) {
      const at = `seed ${seed}, step ${step}, ${columns}x${rows}`;
      const frame = panel.draw(columns, rows);
      assert.ok(frame.length <= rows, at);
      for (const row of frame) {
        assert.equal(cellWidth(row), columns, `${at}: ${row}`);
        assert.ok(visibleWidth(row) <= columns, `${at}: ${row}`);
        assert.doesNotMatch(row, /[\x00-\x1f\u202e]/, at);
      }
      if (columns >= 32 && rows >= 10) assert.match(frame.slice(-3).join("\n"), /Esc/, at);
      const act = below(9);
      if (act < 5) press(pick(KEYS));
      else if (act === 5)
        [columns, rows] = pick([
          [1 + below(20), 1 + below(6)],
          [32 + below(200), 10 + below(70)],
        ]);
      else if (act === 6) panel.at(below(columns), below(frame.length))?.();
      else if (act === 7) panel.scroll(pick([-3, -1, 1, 3]));
      else change();
    }
  }
});
