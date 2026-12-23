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
    context: { ...base.context, categories: [] },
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
  const turn = () => s.questions.at(-1).entryId;
  s.screen(100, 24);
  assert.equal(turn(), "e-2000");
  s.keys("k");
  assert.equal(turn(), "e-1999");
  s.keys("g");
  assert.equal(turn(), "e-0");
  assert.match(s.screen(100, 24), /0–999, End: latest/);
  for (let i = 1; i < TOTAL; i++) {
    s.keys("j");
    assert.equal(turn(), "e-" + i);
  }
  assert.doesNotMatch(s.screen(100, 24), /End: latest/);
  assert.match(s.selected(100, 24), /turn 2999/);
  s.keys("home", "end");
  assert.equal(turn(), "e-2999");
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
    assert.equal(step(), i + 1);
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
  s.keys("5");
  const visible = () => [...s.screen(45, 18).matchAll(/event (\d+)/g)].map(([, n]) => Number(n));
  for (let i = EVENTS - 1; i >= 0; i--) {
    assert.ok(visible().includes(i), "event " + i);
    s.keys("down");
  }
  for (let i = 0; i < EVENTS; i++) s.keys("up");
  assert.equal(visible()[0], EVENTS - 1);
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
  s.keys("6", "g", "enter");
  for (let i = 0; i < RUNS; i++) {
    assert.equal(s.questions.at(-1).callId, "run-" + i);
    assert.ok(s.screen(80, 20).includes("Script " + (i + 1) + " "));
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
  s.screen();
  s.keys("4", "down", "down", "G");
  assert.match(s.selected(), /Harness reminder/);
  s.keys("home");
  assert.match(s.selected(), /preamble/);
  s.keys("end");
  assert.match(s.selected(), /Harness reminder/);
  s.keys("6", "]", "enter", "end");
  assert.equal(s.questions.at(-1).callId, "run-4");
  s.keys("g");
  assert.equal(s.questions.at(-1).callId, "run-0");
  assert.ok(s.questions.every((q) => q.kind !== "page"));
});
