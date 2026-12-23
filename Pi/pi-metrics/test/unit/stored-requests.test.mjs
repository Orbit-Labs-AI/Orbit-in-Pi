import assert from "node:assert/strict";
import test from "node:test";
import { ENTRY } from "../../src/contract/entries.ts";
import { RequestLedger } from "../../src/requests/request-ledger.ts";
import { RunMeter } from "../../src/requests/run-meter.ts";
import { StoredRequests } from "../../src/requests/stored-requests.ts";
import { THROUGHPUT_BASIS } from "../../src/requests/throughput.ts";
import { handClock, recordOf, REPLY } from "../support/requests.mjs";

const FULL_REQUEST = "reported_output_tokens/full_request_elapsed_seconds";
const REPORTED_STREAM = "reported_output_tokens/observed_stream_elapsed_seconds";

const custom = (customType, data) => ({ customType, data });
const stream = (ttft, end) => [[ttft, "thinking_delta", "a"], [end]];

/** What a branch with these replies reads from these entries; reading must not change them. */
function read(replies, ...entries) {
  const before = JSON.stringify(entries);
  const stored = new StoredRequests(new Set(replies));
  for (const entry of entries) stored.read(entry);
  const ledger = new RequestLedger();
  ledger.restore(stored);
  assert.equal(JSON.stringify(entries), before);
  return { stored, ledger };
}

/** An activity of these records, as a release with another basis for its rates stored it. */
function activityOf(records, basis) {
  const run = new RunMeter(true, handClock());
  for (const record of records) {
    record.runId = run.id;
    record.requestIndex = run.startRequest(record.requestId);
    run.completeRequest(record);
    record.run = run.view();
    if (basis)
      Object.assign(record, {
        throughputBasis: basis,
        outputTps: 999,
        run: { ...record.run, throughputBasis: basis, effectiveTps: 999 },
      });
  }
  return { ...run.view("settled"), ...(basis ? { throughputBasis: basis, effectiveTps: 999 } : {}) };
}

test("a branch has the last record of each of its replies, and none of another branch", () => {
  const [a, again, b] = [recordOf(), recordOf(REPLY, { output: 50 }), recordOf(REPLY, { id: "b" })];
  const { stored, ledger } = read(
    ["a"],
    custom(ENTRY.request, a),
    custom(ENTRY.request, again),
    custom(ENTRY.request, b),
  );
  assert.deepEqual(stored.records, [again]);
  assert.deepEqual([ledger.count, ledger.latest], [1, again]);
});

test("a record that breaks the format is ignored", () => {
  const good = recordOf();
  for (const bad of [
    null,
    {},
    [],
    { ...good, schemaVersion: 3 },
    { ...good, ttftMs: NaN },
    { ...good, usage: {} },
    { ...good, run: {} },
    { ...good, throughputBasis: "guessed" },
  ])
    assert.deepEqual(read(["a"], custom(ENTRY.request, bad)).stored.records, []);
});

test("an activity counts where all its replies are, whichever entry carries it", () => {
  const record = recordOf();
  const run = activityOf([record]);
  for (const entry of [
    custom(ENTRY.run, run),
    custom(ENTRY.request, { ...record, run }),
    custom(ENTRY.trace, { kind: "response_checkpoint", record: { ...record, run } }),
    custom(ENTRY.trace, { kind: "request_interrupted", run }),
    custom(ENTRY.trace, { kind: "first_observation", run }),
  ]) {
    assert.deepEqual(read(["a"], entry).stored.runs, [run]);
    assert.deepEqual(read(["b"], entry).stored.runs, []);
  }
  const unborn = { ...run, state: "running", requestCount: 0, messageEntryIds: [] };
  assert.deepEqual(read(["a"], custom(ENTRY.run, unborn)).stored.runs, [], "a start whose prompt was forked away");
  assert.deepEqual(read(["a"], custom(ENTRY.trace, { kind: "samples", run })).stored.runs, []);
});

test("an activity whose session ended first was interrupted, and has no rate", () => {
  const running = { ...activityOf([recordOf()]), state: "running" };
  const { latestRun } = read(["a"], custom(ENTRY.run, running)).ledger;
  assert.deepEqual(
    [latestRun.state, latestRun.effectiveTps, latestRun.recordingComplete],
    ["interrupted", null, false],
  );
  const once = { ...activityOf([recordOf()]), state: "interrupted", effectiveTps: 100 };
  assert.equal(
    read(["a"], custom(ENTRY.run, once)).ledger.latestRun.effectiveTps,
    null,
    "also one an old release gave a rate",
  );
});

test("records of the first schema keep their times, and get their rate from the stream", () => {
  const old = { ...recordOf(), schemaVersion: 1, outputTps: 999, run: undefined };
  const { stored, ledger } = read(["a"], custom(ENTRY.requestV1, old));
  assert.deepEqual([ledger.count, ledger.covered.rate, ledger.retainedRate, stored.runs.length], [1, 100, 100, 0]);
});

test("activities stored with rates over the whole request are read with rates over the stream", () => {
  const records = [
    recordOf(stream(20_000, 21_000), { id: "a", output: 100 }),
    recordOf(stream(60_000, 63_000), { id: "b", output: 200 }),
  ];
  const { coveredStreamMs: _none, ...run } = activityOf(records, FULL_REQUEST);
  const entries = records.map((record) => custom(ENTRY.request, record));
  const [restored] = read(["a", "b"], ...entries, custom(ENTRY.run, run)).stored.runs;
  assert.deepEqual(
    [restored.effectiveTps, restored.coveredStreamMs, restored.coveredRequestMs, restored.throughputBasis],
    [75, 4000, 84_000, THROUGHPUT_BASIS],
  );
  const [missing] = read(["a", "b"], entries[0], custom(ENTRY.run, run)).stored.runs;
  assert.equal(missing.effectiveTps, null, "without the times of every request nobody knows it");
  const untimed = custom(ENTRY.request, { ...records[1], streamMs: null, ttftMs: null });
  const { stored, ledger } = read(["a", "b"], entries[0], untimed, custom(ENTRY.run, run));
  assert.deepEqual([stored.runs[0].effectiveTps, ledger.covered.requests], [null, 1]);
});

test("activities of 0.0.16 are read without the reasoning their provider never streamed", () => {
  const silent = (id) => recordOf([[1000, "text_delta", "visible"], [3000]], { id });
  const records = [silent("a"), silent("b")];
  const run = activityOf(records, REPORTED_STREAM);
  const { stored, ledger } = read(
    ["a", "b"],
    ...records.map((record) => custom(ENTRY.request, record)),
    custom(ENTRY.run, run),
  );
  assert.deepEqual([stored.runs[0].effectiveTps, ledger.covered.rate], [30, 30], "60 tokens in 2 s each");
});

test("the rate shown after a resume is the last one that was certain", () => {
  const last = (records) =>
    read(
      records.map(({ messageEntryId }) => messageEntryId),
      ...records.map((record) => custom(ENTRY.request, record)),
    ).ledger.retainedRate;
  const [a, b, failed] = [
    recordOf(stream(20_000, 21_000), { id: "a", output: 100 }),
    recordOf(stream(60_000, 63_000), { id: "b", output: 200 }),
    recordOf(REPLY, { id: "c", stopReason: "error" }),
  ];
  activityOf([a, b, failed], FULL_REQUEST);
  assert.equal(last([]), null);
  assert.equal(last([a]), 100);
  assert.equal(last([a, b]), 75, "over the activity, not the latest request");
  assert.equal(last([a, b, failed]), 75, "a request that failed takes nothing back");
  assert.equal(last([b, failed]), null, "an activity with a gap has none");
  assert.equal(last([a, { ...b, streamMs: null }]), 100);
  const next = recordOf(stream(1000, 3000), { id: "next", output: 40, identity: { runId: "another" } });
  assert.equal(last([a, b, failed, next]), 20);
});

test("times and rates of the branch are weighted by what they cover", () => {
  const ledger = new RequestLedger();
  ledger.add(recordOf(stream(800, 1000), { id: "a", output: 100 }));
  ledger.add(recordOf(stream(1600, 3800), { id: "b", output: 200 }));
  ledger.add(recordOf([[500]], { id: "c", stopReason: "error" }));
  const {
    meanTtftMs,
    minTtftMs,
    maxTtftMs,
    p50TtftMs,
    p95TtftMs,
    effTps,
    tpotMs,
    coveredRequests,
    totalRequests,
    wallSplit,
  } = ledger.latency(undefined, undefined);
  assert.deepEqual([meanTtftMs, minTtftMs, maxTtftMs, p50TtftMs, p95TtftMs], [1200, 800, 1600, 800, 1600]);
  assert.deepEqual([effTps, tpotMs, coveredRequests, totalRequests], [125, 8, 2, 3]);
  assert.deepEqual([wallSplit.ttftMs, wallSplit.streamMs], [2400, 2400]);
  assert.equal(new RequestLedger().latency(undefined, undefined).effTps, null);
});
