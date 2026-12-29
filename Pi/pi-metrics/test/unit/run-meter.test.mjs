import assert from "node:assert/strict";
import test from "node:test";
import { RunMeter } from "../../src/requests/run-meter.ts";
import { handClock } from "../support/requests.mjs";

test("a run keeps its first arrival and counts overlapping tools only once, including a reused id", () => {
  const clock = handClock();
  const run = new RunMeter(true, clock);
  clock.time = 1000;
  run.observe();
  clock.time = 2000;
  run.startTool("a");
  clock.time = 3000;
  run.startTool("b");
  run.startTool("b/1");
  clock.time = 5000;
  run.endTool("b/1");
  run.endTool("b");
  assert.equal(run.view().toolMs, 3000);
  clock.time = 7000;
  run.endTool("a");
  run.endTool("unknown");
  clock.time = 9000;
  run.observe();
  run.startTool("a");
  clock.time = 9500;
  assert.deepEqual(run.summary(null), { run: run.id, ttftMs: 1000, toolMs: 5500, aborted: null });
  run.endTool("a");
  clock.time = 12_000;
  assert.deepEqual(run.summary(false), { run: run.id, ttftMs: 1000, toolMs: 5500, aborted: false });
});

test("a final record replaces the preview; a failed or interrupted reply cannot hide an earlier rate", () => {
  const run = new RunMeter(false, handClock());
  run.observe();
  run.completeRequest(null);
  run.preview([40, 1000]);
  assert.equal(run.rate, 40);
  run.completeRequest([90, 1000]);
  assert.equal(run.rate, 90);
  run.preview([180, 2000]);
  assert.equal(run.view().effectiveTps, 90);
  run.completeRequest([60, 2000]);
  run.completeRequest(null);
  assert.deepEqual([run.view().ttftMs, run.rate], [null, 50]);
  assert.equal(run.summary(true).aborted, true);
});

test("the next reply does not reread any previous one", () => {
  const run = new RunMeter();
  let reads = 0;
  for (let n = 1; n <= 100; n++) {
    run.preview([1, 1000]);
    const interval = [100, 1000];
    Object.defineProperty(interval, 0, {
      get() {
        reads++;
        return 100;
      },
    });
    run.completeRequest(interval);
    assert.equal(run.view().effectiveTps, 100);
    assert.equal(reads, n);
  }
});
