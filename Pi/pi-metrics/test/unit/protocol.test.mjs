import assert from "node:assert/strict";
import test from "node:test";
import { applyDashboardDelta } from "../../src/protocol/delta.ts";
import { createNdjsonParser, encodeFrame } from "../../src/protocol/messages.ts";
import { CODEMODE_HISTORY, DASHBOARD_WINDOW } from "../../src/protocol/snapshot.ts";

const turn = (turnIndex) => ({ turnIndex, entryId: `e${turnIndex}`, ttftMs: null });
const point = (stepIndex) => ({ stepIndex, entryId: `e${stepIndex}`, ttftMs: null });
const grown = (at) => ({ type: "patch", version: at, turnsAppend: [turn(at)], pointsAppend: [point(at)] });
const snapshot = (fields = {}) => ({
  version: 0,
  session: { status: "idle" },
  model: {},
  telemetry: { latency: { meanTtftMs: 5 } },
  turns: [],
  trajectory: { points: [], events: [] },
  codemode: { executions: [] },
  ...fields,
});
const tick = (fields = {}) => ({ type: "live_tick", version: 9, updatedAtMs: 1, status: "working", ...fields });

test("messages are read whole however a socket cuts them, and one that is broken or too long costs only itself", () => {
  const read = (pieces, limit) => {
    const messages = [];
    const parse = createNdjsonParser((message) => messages.push(message), limit);
    for (const piece of pieces) parse(piece);
    return messages;
  };
  const first = { type: "delta", text: "中文 🙂" };
  const second = { type: "shutdown" };
  const frames = Buffer.from(encodeFrame(first) + encodeFrame(second));
  for (let cut = 0; cut <= frames.length; cut++)
    assert.deepEqual(read([frames.subarray(0, cut), frames.subarray(cut)]), [first, second], `cut at ${cut}`);
  assert.deepEqual(read(["not json\n", "42\n\n", encodeFrame(second)]), [second]);
  assert.deepEqual(read(["x".repeat(50), "x".repeat(50), `"}\n${encodeFrame(second)}`], 64), [second]);
});

test("a turn costs a dashboard the same however long the session is, and only the latest are kept", () => {
  let known = snapshot();
  const { turns, trajectory } = known;
  let dropped = 0;
  for (let at = 0; at < 3 * DASHBOARD_WINDOW; at++) {
    known = applyDashboardDelta(known, grown(at), (_next, trim) => {
      assert.equal(trim.points, trim.turns.length);
      dropped += trim.turns.length;
    });
    assert.ok(known.turns === turns && known.trajectory === trajectory, "lists grow in place");
  }
  assert.ok(turns.length >= DASHBOARD_WINDOW && turns.length <= DASHBOARD_WINDOW * 1.25);
  assert.deepEqual([turns[0].turnIndex, turns.at(-1).turnIndex], [dropped, 3 * DASHBOARD_WINDOW - 1]);
});

test("a live tick moves the figures of the running request and its scripts, and leaves the rest", () => {
  const executions = Array.from({ length: CODEMODE_HISTORY }, (_, at) => ({ callId: `c${at}`, status: "ok" }));
  const last = `c${CODEMODE_HISTORY - 1}`;
  const live = { activeCount: 1, executions: [last, "new"].map((callId) => ({ callId, status: "running" })) };
  const next = applyDashboardDelta(
    snapshot({ codemode: { activeCount: 0, executions } }),
    tick({ waitingMs: null, activeTtftMs: 550, liveObsTps: 95, effTps: null, codemodeLive: live }),
  );
  assert.deepEqual(next.telemetry.latency, {
    meanTtftMs: 5,
    waitingMs: null,
    activeTtftMs: 550,
    liveObsTps: 95,
    effTps: null,
  });
  assert.deepEqual([next.version, next.session.status, next.codemode.activeCount], [9, "working", 1]);
  const { executions: shown } = next.codemode;
  assert.deepEqual([shown.length, shown[0].callId, shown.at(-1).callId], [CODEMODE_HISTORY, "c1", "new"]);
  assert.equal(shown.find(({ callId }) => callId === last).status, "running");
});

test("times that arrive late find their turn, also after the oldest left, and not one of another branch", () => {
  const known = snapshot({ turns: [turn(7), turn(8)], trajectory: { points: [point(3), point(8)], events: [] } });
  const timing = (fields) => ({ entryId: "e8", turnIndex: 8, stepIndex: 4, ttftMs: 12, ...fields });
  const next = applyDashboardDelta(known, {
    type: "patch",
    version: 1,
    timings: [
      timing(),
      timing({ entryId: "gone", turnIndex: 7, ttftMs: 99 }),
      timing({ turnIndex: 2, stepIndex: 40, ttftMs: 99 }),
    ],
  });
  assert.deepEqual(
    [next.turns.map(({ ttftMs }) => ttftMs), next.trajectory.points.map(({ ttftMs }) => ttftMs)],
    [
      [null, 12],
      [null, 12],
    ],
  );
});

test("a snapshot replaces what a dashboard knew and stays the engine's own, and a change of nothing is nothing", () => {
  const engine = snapshot({ turns: [turn(0)], trajectory: { points: [point(0)], events: [] } });
  const known = applyDashboardDelta(snapshot({ turns: [turn(7)] }), { type: "snapshot", snapshot: engine });
  assert.deepEqual(known, engine);
  const next = applyDashboardDelta(known, { ...grown(1), session: { status: "working" } });
  assert.deepEqual([next.turns.length, next.session.status, next.version], [2, "working", 1]);
  assert.equal(engine.turns.length, 1);
  assert.equal(applyDashboardDelta(null, grown(1)), null);
});
