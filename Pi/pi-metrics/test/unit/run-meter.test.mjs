import assert from "node:assert/strict";
import test from "node:test";
import { RunMeter } from "../../src/requests/run-meter.ts";
import { handClock, recordOf } from "../support/requests.mjs";

function activity(started = true) {
  const clock = handClock();
  const run = new RunMeter(started, clock);
  const steps = {
    begin: (id) => run.startRequest(id),
    end: (id, options) => run.completeRequest(recordOf(options?.events, { id, ...options })),
    see: (kind) => run.observe(kind),
    tool: (toolCallId, more = {}) => run.startTool({ toolCallId, toolName: "read", ...more }),
    done: (toolCallId, more = {}) => run.endTool({ toolCallId, ...more }, false),
    loop: () => run.nextLoop(),
  };
  /** Runs `[time, step, ...arguments]`. */
  const play = (...events) => {
    for (const [time, step, ...args] of events) {
      clock.time = time;
      steps[step]?.(...args);
    }
    return run;
  };
  return { run, play };
}

test("an activity waits once for its first token, and its tools take the time while any of them ran", () => {
  const { run, play } = activity();
  play(
    [0, "begin", "a"],
    [1000, "see", "thinking_delta"],
    [2000, "end", "a", { output: 100 }],
    [2000, "tool", "one"],
    [3000, "tool", "two"],
    [4000, "tool", "two/1", { parentToolCallId: "two" }],
    [4500, "done", "two/1"],
    [5000, "done", "two"],
    [7000, "done", "one"],
    [10_000, "loop"],
    [10_000, "begin", "b"],
  );
  assert.deepEqual([run.view().ttftMs, run.view().effectiveTps], [1000, null], "a request that runs has no rate yet");
  play([12_000, "see", "text_delta"], [13_000, "end", "b", { output: 50, reasoning: 0 }]);
  const settled = run.view("settled");
  assert.deepEqual(
    [
      settled.ttftMs,
      settled.firstTextMs,
      settled.elapsedMs,
      settled.toolWallMs,
      settled.loops,
      settled.pendingRequests,
    ],
    [1000, 12_000, 13_000, 5000, 2, 0],
  );
  assert.deepEqual([settled.reportedOutputTokens, settled.coveredStreamMs, settled.effectiveTps], [150, 2000, 75]);
  assert.deepEqual(
    settled.tools.map(({ toolCallId, durationMs }) => [toolCallId, durationMs]),
    [
      ["one", 5000],
      ["two", 2000],
      ["two/1", 500],
    ],
  );
  assert.equal(settled.recordingComplete, true);
});

test("the lists of an activity are kept when it ends, not with every request on the way", () => {
  const { play } = activity();
  const run = play(
    [0, "begin", "a"],
    [0, "tool", "c", { requestId: "a" }],
    [100, "done", "c", { requestId: "a" }],
    [200, "begin", "b"],
    [200, "tool", "c", { requestId: "b" }],
    [400, "done", "c", { requestId: "b" }],
  );
  const { toolCount, listsComplete, tools, requestIds } = run.view();
  assert.deepEqual([toolCount, listsComplete, tools, requestIds], [2, false, [], []]);
  const settled = run.view("settled");
  assert.deepEqual(
    settled.tools.map(({ requestId }) => requestId),
    ["a", "b"],
    "two requests can use the same call id",
  );
  assert.equal(settled.toolWallMs, 300);
});

test("a rate that does not cover every request is not shown, and what it covers is told", () => {
  const { play } = activity(false);
  const view = play(
    [100, "begin", "a"],
    [100, "end", "a"],
    [100, "begin", "b"],
    [100, "end", "b", { stopReason: "aborted" }],
  ).view("settled", true);
  assert.deepEqual([view.ttftMs, view.elapsedMs, view.effectiveTps], [null, null, null], "nobody saw it start");
  assert.deepEqual(
    [view.eligibleRequests, view.coveredOutputTokens, view.reportedOutputTokens, view.aborted],
    [1, 100, 200, true],
  );
});

test("a final record takes the place of the provisional one", () => {
  const { play } = activity();
  const run = play([0, "begin", "a"], [2000, "end", "a", { output: 40 }], [2100, "end", "a", { output: 90 }]);
  assert.deepEqual([run.view().completedRequests, run.view().reportedOutputTokens], [1, 90]);
});

test("a new reply and its final record do not read earlier requests again", () => {
  const { run } = activity();
  let reads = 0;
  const complete = (id, output, stored) => {
    const record = recordOf(undefined, { id, output });
    run.completeRequest({
      ...record,
      messageEntryId: stored ? id : "",
      samplesComplete: stored,
      get usage() {
        reads++;
        return record.usage;
      },
    });
    return run.view();
  };
  const count = 100;
  let single;
  for (let n = 1; n <= count; n++) {
    const id = run.startRequest("r" + n);
    const before = reads;
    const provisional = complete("r" + id, 50, false);
    const final = complete("r" + id, 100, true);
    assert.equal(provisional.reportedOutputTokens, 100 * (n - 1) + 50);
    assert.deepEqual([final.completedRequests, final.reportedOutputTokens, final.effectiveTps], [n, 100 * n, 100]);
    single ??= reads - before;
    assert.equal(reads - before, single, "the same work as the first request");
  }
  const end = run.view("settled");
  assert.equal(end.recordingComplete, true);
  assert.deepEqual(end.messageEntryIds, end.requestIds);
  assert.equal(reads, count * single);
});

test("an activity that was interrupted, or lost a tool or a record, says so and claims no rate", () => {
  const interrupted = activity().play([0, "begin", "a"], [2000, "end", "a", { id: "" }]);
  assert.equal(interrupted.view().effectiveTps, 100, "a rate so far, while it runs");
  assert.deepEqual(
    [interrupted.view("interrupted").effectiveTps, interrupted.view("interrupted").recordingComplete],
    [null, false],
  );
  const running = activity().play([0, "begin", "a"], [1, "tool", "c"], [2000, "end", "a"]);
  assert.equal(running.view("settled").recordingComplete, false, "a tool still runs");
  const unknown = activity().play([0, "begin", "a"], [1, "done", "never-started"], [2000, "end", "a"]);
  assert.equal(unknown.view("settled").recordingComplete, false);
});
