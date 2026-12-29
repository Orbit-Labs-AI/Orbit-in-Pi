import assert from "node:assert/strict";
import test from "node:test";
import { stripVTControlCharacters as plain } from "node:util";
import { visibleWidth } from "@earendil-works/pi-tui";
import { cellWidth } from "../../src/kit/layout/cells.ts";
import { makeRichSnapshot } from "../support/dashboard-fixture.mjs";
import { display } from "../support/dashboard-host.mjs";

/** Split panes, phones in both directions, and large screens. */
const WIDTHS = [32, 40, 48, 60, 80, 100, 120, 160, 240];
const HEIGHTS = [10, 15, 24, 45, 80];
const SIZES = WIDTHS.flatMap((columns) => HEIGHTS.map((rows) => [columns, rows]));
const TABS = ["Overview", "Agents", "Context", "Inspector", "Trajectory", "Codemode"];

const NAME = "报告📊 工程师👩‍💻 Café é 研究记录 Alpha-beta-0123456789";
const MODEL = "research-lab/large-context-reasoning-extended-preview-2026-12-28-上海-🦊-v4";
const HOSTILE = "\x1b]2;pwn\x07\nnext\x1b[2J";
const squeezed = (text) => text.replace(/\s/g, "");

/** A session whose names are as long and as hostile as they can be. */
function longSnapshot() {
  const snap = makeRichSnapshot();
  snap.session.sessionName = `${NAME} ${"very-long/".repeat(20)}${HOSTILE}`;
  Object.assign(snap.agents.nodes[1], { label: `${NAME}${HOSTILE}`, model: MODEL });
  Object.assign(snap.model, { id: MODEL, responseModel: `${MODEL}-answers` });
  for (const turn of snap.turns) Object.assign(turn, { preview: NAME.repeat(4) + HOSTILE, model: MODEL });
  for (const event of snap.trajectory.events) event.detail = `${NAME.repeat(6)} the end${HOSTILE}`;
  snap.contents.categories[1].items[0].name = `/work/${"deep/".repeat(30)}AGENTS.md`;
  snap.codemode.executions[0].spans[0].name = `tools.mcp__${"long_".repeat(20)}tool`;
  return snap;
}

test("every tab, what opens from it, its menus and the help fit every screen and lead away from it", () => {
  const scenes = [
    ...["1", "2", "3", "4", "5", "6"].map((tab) => [tab]),
    ["2", "down", "enter"],
    ["3", "end", "up", "enter", "down", "enter"],
    ["4", "up", "enter", "x"],
    ["4", "/", "a"],
    ["5", "enter"],
    ["5", "e", "enter"],
    ["6", "down", "enter"],
    ["?"],
  ];
  for (const truecolor of [true, false]) {
    const d = display(longSnapshot(), { look: { theme: truecolor ? "dark" : "light", truecolor } });
    for (const keys of scenes)
      for (const [columns, rows] of truecolor ? SIZES : SIZES.filter((_, at) => at % 7 === 0)) {
        const at = `${keys} at ${columns}x${rows}`;
        d.keys("escape", "escape", "escape", "1");
        d.lines(columns, rows);
        d.keys(...keys);
        const frame = d.lines(columns, rows);
        assert.equal(frame.length, rows, at);
        for (const row of frame) {
          assert.equal(cellWidth(row), columns, `${at}: ${plain(row)}`);
          assert.ok(visibleWidth(row) <= columns, at);
          assert.doesNotMatch(row, /[\r\n]|\x1b\]|\x1b\[2J|pwn/);
        }
        assert.match(plain(frame.join("\n")), keys.includes("/") ? /Esc cancel/ : /q close|Esc back/, at);
        // What is typed into the search is no key.
        if (keys.includes("/")) d.keys("escape");
      }
  }
});

test("a pane that is dragged to almost nothing overflows no more than any other", () => {
  const d = display(makeRichSnapshot());
  for (const tab of ["1", "2", "3", "4", "5", "6", "?"]) {
    d.keys(tab);
    for (const [columns, rows] of [
      [19, 7],
      [10, 12],
      [8, 5],
      [1, 1],
      [0, 2],
      [7, 0],
    ]) {
      const frame = d.lines(columns, rows);
      assert.ok(frame.length <= rows);
      for (const row of frame) assert.ok(visibleWidth(row) <= columns, `${tab} at ${columns}x${rows}`);
    }
  }
});

test("the figures one looks for first are whole on every screen, and numbers end below each other", () => {
  const figures = [
    ["Cost", "$0.760"],
    ["Speed", "84.2 tok/s"],
    ["Context left", "384k"],
    ["Agents running", "2"],
  ];
  const d = display(makeRichSnapshot());
  for (const [columns, rows] of SIZES) {
    const shown = d.screen(columns, rows).split("\n");
    const at = `${columns}x${rows}\n${shown.join("\n")}`;
    if (columns < 70) {
      const ends = figures.map(([name, value]) => {
        const row = shown.find((line) => line.startsWith(`  ${name} `)) ?? "";
        assert.ok(row.includes(` ${value}`), `${name}: ${at}`);
        return row.indexOf(` ${value}`) + 1 + value.length;
      });
      const others = shown.flatMap(
        (line) => /^ {4}[A-Z][\w ]*? {2,}\S+(?: of \d+| tok\/s)?(?= |$)/.exec(line)?.[0].length ?? [],
      );
      assert.equal(new Set([...ends, ...others]).size, 1, `one right edge at ${at}`);
    } else {
      const names = shown.findIndex((line) => figures.every(([name]) => line.includes(name)));
      for (const [name, value] of figures) {
        const column = shown[names].indexOf(name);
        assert.equal(shown[names + 1].slice(column, column + value.length), value, at);
      }
    }
  }
});

test("Overview explains both parts of a mixed total", () => {
  const snap = makeRichSnapshot();
  snap.telemetry.grandTotals.equivalentCost = 0.12;
  const d = display(snap);
  for (const width of [40, 120]) {
    const shown = squeezed(d.screen(width, 45));
    assert.ok(shown.includes(squeezed("COST $0.64 · PLAN ≈$0.12")), shown);
  }
});

test("every tab can be reached by taps alone, where it stands or behind More", () => {
  for (const [columns, rows] of SIZES) {
    const d = display(longSnapshot());
    for (const label of [...TABS, ...TABS.toReversed()]) {
      const name = `${TABS.indexOf(label) + 1} ${label}`;
      if (!d.screen(columns, rows).includes(name)) {
        d.clickOn("More");
        assert.match(d.screen(columns, rows), /─ Tabs ─/);
        d.clickOn(label);
      } else d.clickOn(name);
      assert.ok(d.screen(columns, rows).includes(name), `${name} at ${columns}x${rows}`);
      assert.equal(
        d.view.bar(columns, 1, plainLook).some(({ text }) => text.includes(`[${name}`)),
        true,
      );
    }
  }
});
/** Marks what is selected, so that a test can see it. */
const plainLook = { fg: (_color, text) => text, bg: (_color, text) => `[${text.trim()}]`, bold: (text) => text };

/** All that is open, at the same width on a screen so high that nothing has to be scrolled, without what is around it. */
function readAll(d, columns) {
  const frame = d.screen(columns, 400).split("\n");
  const title = frame.findLastIndex((row) => /─ .* ─{2,}/.test(row));
  const rows = frame.slice(Math.max(0, title)).map((row) => row.slice(row.indexOf("│") + 1));
  return squeezed(rows.join(""));
}

test("what a small list leaves out or shortens stands whole in what it opens", () => {
  const long = longSnapshot();
  const agent = long.agents.nodes[1];
  for (const [columns, rows] of [
    [32, 10],
    [40, 15],
    [40, 45],
    [80, 24],
    [100, 15],
    [160, 45],
  ]) {
    const at = `${columns}x${rows}`;
    const d = display(long);
    d.lines(columns, rows);
    d.keys("2", "down", "enter");
    assert.match(d.screen(columns, rows), /Esc back/, at);
    const read = readAll(d, columns);
    for (const part of [
      NAME,
      agent.model,
      "$0.021",
      "4 turns",
      "920ms",
      "91.5 tok/s",
      "1.8k in",
      "700 out",
      "7k cached",
      "worker-1",
      "tc-swarm-1",
      "child-1",
    ])
      assert.ok(read.includes(squeezed(part)), `${part} of the agent at ${at}`);
    d.keys("5", "e", "enter");
    const event = readAll(d, columns);
    assert.ok(event.includes(squeezed(`${NAME.repeat(6)} the end`)), `the event at ${at}`);
    d.keys("6", "home", "down", "enter");
    assert.ok(readAll(d, columns).includes(squeezed(`mcp__${"long_".repeat(20)}tool`)), `the call at ${at}`);
    if (columns > 100) continue; // The sheet has columns there, whose rows would run into each other here.
    d.keys("1");
    const sheet = readAll(d, columns);
    assert.ok(sheet.includes(squeezed(`${NAME} ${"very-long/".repeat(20)}`)), `the session at ${at}`);
    assert.ok(sheet.includes(squeezed(`${MODEL}-answers`)), `the model at ${at}`);
  }
});

test("what belongs to the selected item stands beside the list, below it or over it, by the room there is", () => {
  const d = display(makeRichSnapshot());
  d.keys("4", "up");
  const beside = d.screen(160, 45).split("\n");
  assert.ok(
    beside.some((row) => /All {2}Harness.*│ ─ Turn 2 · Assistant ─/.test(row)),
    beside.join("\n"),
  );
  const below = d.screen(84, 56);
  assert.match(below, /› 2 {2}Assistant[^]*\n─ Turn 2 · Assistant ─/);
  assert.doesNotMatch(d.screen(40, 15), /Turn 2 · Assistant/);
  d.clickOn("Running c");
  assert.match(d.screen(40, 15), /^─ Turn 2 · Assistant ─/, "alone on a low screen");
  assert.match(d.screen(40, 24), /4 Inspector[^]*─ Turn 2 · Assistant ─/, "with the tabs on a higher one");
  assert.match(d.screen(160, 45), /│ ─ Turn 2 · Assistant ─/, "and beside the list again on a wide one");
});

test("a turned screen keeps what is open, its place in the text, and the way back to the same row", () => {
  const text = Array.from({ length: 300 }, (_, i) => `line ${i} ${"word ".repeat(i % 30)}`).join("\n");
  const section = { kind: "assistant", title: "Reply", badge: null, tokens: 1, rawChars: 1, collapsedByDefault: false };
  const snap = makeRichSnapshot();
  const d = display(snap, {
    ask: (_question, receive) => receive({ ...snap.turns[1], sections: [{ ...section, content: text }] }),
  });
  d.lines(100, 24);
  d.keys("4", "up", "enter");
  for (let page = 0; page < 6; page++) {
    d.lines(100, 24);
    d.keys("pageDown");
  }
  const top = (screen) => Number(/line (\d+)/.exec(screen)[1]);
  const before = top(d.screen(100, 24));
  assert.ok(before > 20);
  for (const [columns, rows] of [
    [40, 45],
    [32, 10],
    [240, 80],
    [160, 15],
    [100, 24],
  ])
    assert.ok(Math.abs(top(d.screen(columns, rows)) - before) <= 1, `${columns}x${rows}`);
  d.keys("escape");
  for (const [columns, rows] of [
    [32, 10],
    [84, 56],
    [160, 45],
  ])
    assert.match(d.selected(columns, rows), /› 2 +Assistant/);
});

test("the first screen of a turn reaches the text even with a long model name, and no section name is lost", () => {
  const snap = longSnapshot();
  const title = "Read " + NAME.repeat(3) + " final section";
  const section = { kind: "assistant", title: "Reply", badge: null, tokens: 1, rawChars: 4, collapsedByDefault: false };
  const d = display(snap, {
    ask: (_q, give) =>
      give({
        ...snap.turns[1],
        sections: [
          { ...section, content: "Here is the reply." },
          { ...section, title, content: "Done." },
        ],
      }),
  });
  d.keys("4", "up", "enter");
  assert.match(d.screen(32, 10), /Here is the reply/);
  const all = readAll(d, 32);
  assert.ok(all.includes(squeezed(title)));
  assert.ok(all.includes(squeezed(snap.turns[1].model)));
});

test("the requests of a worker name the answering provider and model at every width", () => {
  const d = display(makeRichSnapshot(), {
    ask: (_q, give) =>
      give({
        requests: [
          {
            provider: "bill-to",
            model: "different-model",
            ttftMs: 1,
            effTps: 2,
            input: 123,
            output: 4,
            cacheRead: 1,
            costUsd: 0.3,
            equivalentCost: 0.3,
            state: "complete",
          },
        ],
      }),
  });
  d.keys("2", "down", "enter");
  for (const width of [32, 40, 80, 110]) {
    const all = readAll(d, width);
    // The amount in the next column can come between "on" and "plan" when the model wraps.
    assert.match(all, /bill-to\/different-modelon.*plan/, String(width));
    assert.ok(all.includes("$0.300"), String(width));
  }
});
