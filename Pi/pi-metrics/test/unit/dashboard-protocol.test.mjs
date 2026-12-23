import assert from "node:assert/strict";
import test from "node:test";
import { DASHBOARD_WINDOW } from "../../src/protocol/snapshot.ts";
import { makeRichSnapshot } from "../support/dashboard-fixture.mjs";
import { display } from "../support/dashboard-host.mjs";

test("the Inspector and trajectory stay on the same items when the oldest leave the window", () => {
  const base = makeRichSnapshot(),
    size = DASHBOARD_WINDOW;
  const turn = (i) => ({ ...base.turns[1], turnIndex: i, entryId: "e-" + i, preview: "turn " + i });
  const point = (i) => ({ ...base.trajectory.points[0], stepIndex: i, entryId: "e-" + i });
  const snapshot = {
    ...base,
    turns: [],
    trajectory: { points: [], events: [] },
    listTotals: { ...base.listTotals, turns: 0, points: 0, events: 0 },
  };
  const d = display(snapshot);
  function append(i) {
    d.view.receive({
      type: "patch",
      version: i + 2,
      turnsAppend: [turn(i)],
      pointsAppend: [point(i)],
      listTotals: { ...snapshot.listTotals, turns: i + 1, points: i + 1 },
    });
  }
  for (let i = 0; i < size; i++) append(i);
  d.keys("4", "end", "up", "up");
  const selected = "turn " + (size - 3);
  assert.ok(d.selected().includes(selected));
  d.keys("5", "left", "left");
  const step = size - 2 + " of ";
  assert.ok(d.screen().includes(step));
  for (let i = size; i < 2 * size; i++) append(i);
  assert.ok(d.screen().includes(step));
  d.keys("4");
  assert.ok(d.selected().includes(selected));
});

test("a repeated redraw touches visible turns and just the open part of a large reader", () => {
  const base = makeRichSnapshot();
  let hidden = 0,
    first = 0;
  const turns = Array.from({ length: DASHBOARD_WINDOW }, (_, index) => ({
    ...base.turns[1],
    turnIndex: index,
    entryId: "turn-" + index,
    get preview() {
      if (index >= 40) hidden++;
      return "turn " + index;
    },
  }));
  const source = {
    ...base,
    turns,
    context: { ...base.context, categories: [] },
    listTotals: { ...base.listTotals, turns: turns.length },
  };
  const section = {
    kind: "assistant",
    title: "Reply",
    badge: null,
    tokens: null,
    rawChars: 1,
    collapsedByDefault: false,
  };
  const detail = {
    ...turns[0],
    sections: [
      {
        ...section,
        get content() {
          first++;
          return "line\n".repeat(200);
        },
      },
      {
        ...section,
        get content() {
          hidden++;
          return "far below the viewport";
        },
      },
    ],
  };
  const d = display(source, { ask: (_query, reply) => reply(detail) });
  d.keys("4");
  assert.match(d.screen(120, 20), /Turn 0/);
  d.keys("enter", "pageDown");
  for (const width of [120, 100, 120]) assert.match(d.screen(width, 20), /line/);
  assert.equal(first, 1, "a change of width does not read the text again");
  assert.equal(hidden, 0, "redraw never requests the bodies below the window");
});

test("a context item remains selected when token counts change the order of the categories", () => {
  const snapshot = makeRichSnapshot();
  const d = display(snapshot);
  d.keys("3");
  const row = d
    .screen()
    .split("\n")
    .findIndex((line) => line.includes("Harness-Injected Context"));
  d.point(4, row);
  d.keys("down");
  assert.match(d.selected(), /rex_terminal section/);
  const categories = snapshot.context.categories.map((category) =>
    category.key === "harness_injected" ? { ...category, tokens: 60000 } : category,
  );
  d.view.receive({ type: "patch", version: 2, context: { ...snapshot.context, categories } });
  assert.match(d.selected(), /rex_terminal section/);
});

test("late inspector replies cannot overwrite the active selection", () => {
  const snap = makeRichSnapshot();
  const pending = [];
  const { keys, screen } = display(snap, { ask: (q, resolve) => pending.push({ q, resolve }) });
  screen(120, 26);
  keys("4", "end", "up");
  assert.match(screen(120, 26), /Reading…/);
  const turn = snap.turns[1];
  pending.at(-1).resolve({ ...turn, sections: [] });
  pending.at(-2).resolve({ ...snap.turns[2], sections: [] });
  assert.match(screen(120, 26), /Turn 2[^]*It holds no text/);
});

test("a tick changes the current rate and TTFT without losing the session's other figures", () => {
  const d = display(makeRichSnapshot());
  d.view.receive({
    type: "live_tick",
    version: 2,
    updatedAtMs: 1,
    status: "working",
    activeTtftMs: 77,
    liveObsTps: 43.2,
    effTps: 18.2,
  });
  const text = d.screen(140, 40);
  assert.match(text, /18\.2 tok\/s[^]*now ≈43\.2 tok\/s, TTFT 77ms/);
  assert.match(text, /\$0\.760/);
});
