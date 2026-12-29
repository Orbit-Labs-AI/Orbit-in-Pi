import assert from "node:assert/strict";
import test from "node:test";
import { CODEMODE_HISTORY, DASHBOARD_WINDOW } from "../../src/protocol/snapshot.ts";
import { makeRichSnapshot } from "../support/dashboard-fixture.mjs";
import { display } from "../support/dashboard-host.mjs";

const TOTAL = 3000;
const EVENTS = 1500;
const RUNS = 200;

function session({ hold = false } = {}) {
  const base = makeRichSnapshot(1);
  const turns = Array.from({ length: TOTAL }, (_, i) => ({
    ...base.turns[0],
    turnIndex: i,
    entryId: "e-" + i,
    role: "assistant",
    preview: "turn " + i,
  }));
  const points = Array.from({ length: TOTAL }, (_, i) => ({
    ...base.trajectory.points[0],
    stepIndex: i,
    entryId: "e-" + i,
  }));
  const events = Array.from({ length: EVENTS }, (_, i) => ({
    ...base.trajectory.events[0],
    id: "event-" + i,
    stepIndex: i * 2,
    label: "event " + i,
  }));
  const codemode = Array.from({ length: RUNS }, (_, i) => ({
    ...base.codemode.executions[0],
    callId: "run-" + i,
    status: "ok",
  }));
  const lists = { turns, points, events, codemode };
  const snap = {
    ...base,
    contents: { ...base.contents, categories: [] },
    turns: turns.slice(-DASHBOARD_WINDOW),
    trajectory: { points: points.slice(-DASHBOARD_WINDOW), events: events.slice(-DASHBOARD_WINDOW) },
    codemode: {
      ...base.codemode,
      firstRun: RUNS - CODEMODE_HISTORY,
      executions: codemode.slice(-CODEMODE_HISTORY),
      totalExecutions: RUNS,
    },
    listTotals: { turns: TOTAL, points: TOTAL, events: EVENTS, codemode: RUNS },
  };
  const waiting = [];
  const d = display(snap, {
    ask(q, receive) {
      if (q.kind !== "page") return receive(null);
      const { list, start, limit } = q;
      assert.ok(limit > 0 && limit <= (list === "codemode" ? CODEMODE_HISTORY : DASHBOARD_WINDOW));
      const all = lists[list];
      const send = () => receive({ list, start, total: all.length, items: all.slice(start, start + limit) });
      if (hold) waiting.push(send);
      else send();
    },
  });
  return { ...d, waiting };
}

test("the Inspector visits all 3,000 turns, asking for older pages only at the two edges", () => {
  const s = session();
  s.keys("4");
  const check = (i) => {
    assert.match(s.selected(130, 24), new RegExp("turn " + i + "\\b"));
    assert.equal(s.questions.findLast(({ kind }) => kind === "turn").entryId, "e-" + i);
  };
  check(TOTAL - 1);
  for (let i = 0; i < DASHBOARD_WINDOW; i++) s.panel.scroll(-1);
  check(TOTAL - 1 - DASHBOARD_WINDOW);
  s.keys("g");
  check(0);
  assert.match(s.screen(), /older turns, End: the latest/);
  for (let i = 1; i < TOTAL; i++) {
    s.keys("j");
    if (i % DASHBOARD_WINDOW < 2 || (i + 1) % DASHBOARD_WINDOW === 0) check(i);
  }
  assert.doesNotMatch(s.screen(), /older turns/);
  s.keys("home", "end");
  check(TOTAL - 1);
  assert.deepEqual(
    s.questions.filter((q) => q.kind === "page").map((q) => q.start),
    [1000, 0, 1000, 0],
  );
});

test("left and right reach every trajectory step, end follows new traffic", () => {
  const s = session();
  const step = () => Number(/Step +(\d+) of/.exec(s.screen(32, 16))?.[1]);
  s.keys("5", "g");
  for (let i = 0; i < TOTAL; i++) {
    if (i % DASHBOARD_WINDOW < 2 || (i + 1) % DASHBOARD_WINDOW === 0) assert.equal(step(), i + 1);
    s.keys("l");
  }
  s.keys("h");
  assert.equal(step(), TOTAL - 1);
  s.keys("G");
  s.view.receive({
    type: "patch",
    version: 2,
    pointsAppend: [{ ...makeRichSnapshot().trajectory.points[0], stepIndex: TOTAL }],
  });
  assert.equal(step(), TOTAL + 1);
});

test("the events scroll newest first into an older page and back", () => {
  const s = session();
  s.keys("5", "e");
  const event = () => Number(/event (\d+)/.exec(s.selected(45, 18))?.[1]);
  for (const key of ["down", "up"]) {
    for (let i = 0; i < EVENTS; i++) {
      const index = key === "down" ? EVENTS - 1 - i : i;
      if (!i || i === EVENTS - 1 || Math.abs(index - (EVENTS - DASHBOARD_WINDOW)) < 2) assert.equal(event(), index);
      if (i + 1 < EVENTS) s.keys(key);
    }
  }
  s.keys("end");
  assert.equal(event(), 0);
  s.keys("home");
  assert.equal(event(), EVENTS - 1);
});

test("End cancels an unanswered request without letting a late page change the reader", () => {
  const s = session({ hold: true });
  s.keys("4", "g", "G");
  assert.equal(s.waiting.length, 1);
  s.waiting[0]();
  assert.match(s.selected(80, 16), /turn 2999/);
  assert.doesNotMatch(s.screen(100, 16), /0–999/);
});

test("the active chip and inspected run agree while crossing every 64-run boundary", () => {
  const s = session();
  s.keys("6", "g");
  for (let i = 0; i < RUNS; i++) {
    assert.ok(s.selected(88, 36).includes("Script " + (i + 1) + " "));
    assert.equal(s.questions.at(-1).callId, "run-" + i);
    if (i + 1 < RUNS) s.keys("]");
  }
  assert.doesNotMatch(s.screen(), /End: latest/);
});

test("home and end also reach both ends with no older page", () => {
  const base = makeRichSnapshot();
  const runs = Array.from({ length: 5 }, (_, index) => ({ ...base.codemode.executions[0], callId: "run-" + index }));
  const s = display({
    ...base,
    codemode: { ...base.codemode, executions: runs, totalExecutions: 5 },
    listTotals: { ...base.listTotals, codemode: 5 },
  });
  s.screen(160, 36);
  s.keys("4", "down", "down", "G");
  assert.match(s.selected(), /Harness reminder/);
  s.keys("home");
  assert.match(s.selected(), /preamble/);
  s.keys("end");
  assert.match(s.selected(), /Harness reminder/);
  s.keys("6", "[", "end");
  s.screen();
  assert.equal(s.questions.at(-1).callId, "run-4");
  s.keys("g");
  s.screen();
  assert.equal(s.questions.at(-1).callId, "run-0");
  assert.ok(s.questions.every((q) => q.kind !== "page"));
});

test("a new branch forgets the page of the old one even when it arrives late", () => {
  const s = session({ hold: true });
  s.keys("4", "g");
  assert.equal(s.waiting.length, 1);
  s.view.receive({ type: "snapshot", snapshot: makeRichSnapshot(2) });
  s.waiting[0]();
  assert.match(s.selected(160, 24), /Harness reminder/);
});
