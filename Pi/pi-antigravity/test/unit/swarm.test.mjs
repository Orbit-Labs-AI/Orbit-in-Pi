import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { SwarmObservations } from "../../src/metrics/swarm-observations.ts";
import { SwarmReader } from "../../src/swarm/reader.ts";
import { SwarmWatch } from "../../src/swarm/watch.ts";
import { TelemetryReader } from "../../src/telemetry/reader.ts";
import { AgyData, answer } from "../support/agy-data.mjs";

const COORDINATOR = { conversation_id: "coord", role: "Coordinator", phase: "RUNNING" };

/** A Swarm in AGY's data folder. */
function swarm(t, members = {}, title = "Plan review") {
  const dir = tempDir(t);
  const folder = join(dir, "brain", "coord", ".system_generated", "swarm");
  mkdirSync(folder, { recursive: true });
  const [roster, board] = [join(folder, "members.json"), join(folder, "board.jsonl")];
  const write = (next) =>
    writeFileSync(roster, JSON.stringify({ title, members: { coordinator: COORDINATOR, ...next } }));
  write(members);
  const reader = new SwarmReader(dir);
  return { dir, folder, board, write, read: () => reader.read("coord") };
}

test("the phase of a member says whether it works, waits to be woken, or is gone", (t) => {
  const { read } = swarm(t, {
    busy: { conversation_id: "1", phase: "RUNNING" },
    listening: { conversation_id: "2", phase: "running", wake_mode: "mentions" },
    idle: { conversation_id: "3", phase: "RUNNING", wake_mode: "anything" },
    flagged: { conversation_id: "4", phase: "RUNNING", killed: true },
    dead: { conversation_id: "5", phase: "KILLED" },
    done: { conversation_id: "6", phase: "STOPPED" },
    unnamed: { phase: "RUNNING" },
  });
  const status = read();
  assert.deepEqual(
    status.members.map(({ name, phase }) => `${name}: ${phase}`),
    [
      "coordinator: working",
      "busy: working",
      "listening: waiting",
      "idle: waiting",
      "flagged: killed",
      "dead: killed",
      "done: stopped",
    ],
  );
  assert.deepEqual(status.counts, { working: 2, waiting: 2, killed: 2, live: 5 });
  assert.equal(status.hasLiveWorkers, true);
  assert.equal(
    status.workers.some(({ name }) => name === "coordinator"),
    false,
  );
});

test("a Swarm is over when no worker works or waits, and not before it has any member", (t) => {
  const { read, write } = swarm(t, { w: { conversation_id: "1", phase: "RUNNING", wake_mode: "mentions" } });
  assert.equal(read().isSettled, false);
  write({ w: { conversation_id: "1", phase: "STOPPED" } });
  assert.equal(read().isSettled, true);
  assert.equal(new SwarmReader(tempDir(t)).read("coord"), undefined);
});

test("names, roles and models of AGY's reach the screen as plain text", (t) => {
  const escape = "\u001b]0;pwned\u0007";
  const { read } = swarm(
    t,
    {
      [`${escape}worker`]: { conversation_id: "1", phase: "RUNNING", role: `${escape}Worker`, model: `${escape}model` },
    },
    `${escape}Plan review`,
  );
  const status = read();
  assert.equal(status.title, "Plan review");
  assert.deepEqual(
    [status.members[1].name, status.members[1].role, status.members[1].model],
    ["worker", "worker", "model"],
  );
});

test("a roster larger than a settings file may be is still read", (t) => {
  const { read } = swarm(t, { w: { conversation_id: "1", phase: "RUNNING", prompt: "x".repeat(400_000) } });
  assert.equal(read().members.length, 2);
});

test("the number of the newest message follows the board, and starts over when AGY replaces it", (t) => {
  const { board, read } = swarm(t);
  assert.equal(read().boardHead, 0);
  writeFileSync(board, '{"seq":1}\n{"seq":2}\n');
  assert.equal(read().boardHead, 2);
  appendFileSync(board, '{"seq":3}\n{"seq":');
  assert.equal(read().boardHead, 3, "a line that is still being written does not count yet");
  appendFileSync(board, "4}\n");
  assert.equal(read().boardHead, 4);
  writeFileSync(board, '{"seq":1}\n');
  assert.equal(read().boardHead, 1);
});

test("a watch tells of every change until the workers are done, and then ends", async (t) => {
  const { folder, read, write } = swarm(t, { w: { conversation_id: "1", phase: "RUNNING" } });
  const seen = [];
  const watch = new SwarmWatch({ folder, read, onStatus: (status) => seen.push(status.counts.working), everyMs: 20 });
  t.after(() => watch.stop());
  watch.start();
  assert.deepEqual(seen, [2], "it looks at once");
  write({ w: { conversation_id: "1", phase: "STOPPED" } });
  await until(() => seen.at(-1) === 1, "the end of the Swarm");
  const looks = seen.length;
  write({ w: { conversation_id: "1", phase: "RUNNING" } });
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(seen.length, looks);
});

test("each step of a worker is reported to Pi Metrics once, on the account that ran it", (t) => {
  const { dir, read } = swarm(t, {
    "worker alpha": { conversation_id: "w1", phase: "RUNNING", model: "gemini-4-neon" },
  });
  const data = new AgyData(dir);
  data.write("coord", answer({ input: 9999 }));
  data.write(
    "w1",
    answer({
      slug: "gemini-4-neon",
      input: 2000,
      output: 400,
      reasoning: 120,
      cacheRead: 8000,
      ttftMs: 1200,
      streamMs: 600,
    }),
  );
  const reader = new TelemetryReader(dir);
  t.after(() => reader.dispose());
  const observations = new SwarmObservations();
  const collect = () => observations.collect(read(), reader, "antigravity-2", { sessionId: "pi-1", anchorId: "leaf" });
  const [seen, ...others] = collect();
  assert.deepEqual(others, [], "the coordinator's own steps belong to Pi's replies");
  assert.ok(Math.abs(seen.costUsd - (2000 * 3 + 400 * 15 + 8000 * 0.15) / 1e6) < 1e-9);
  const { costUsd: _cost, ...facts } = seen;
  assert.deepEqual(facts, {
    version: 2,
    source: "antigravity-swarm",
    agentId: "worker-alpha",
    requestId: "w1:0",
    sessionId: "pi-1",
    anchorId: "leaf",
    toolCallId: null,
    sequence: 1,
    state: "complete",
    provider: "antigravity-2",
    model: "gemini-4-neon",
    timingBasis: "external_request_start",
    elapsedMs: 1800,
    ttftMs: 1200,
    responseMs: 1800,
    outputTokens: 400,
    reasoningTokens: 120,
    stopReason: "stop",
    mode: "swarm",
    parentAgentId: "coordinator",
    childSessionId: "w1",
    childSessionFile: null,
    inputTokens: 2000,
    cacheReadTokens: 8000,
    cacheWriteTokens: 0,
    cacheWrite1hTokens: null,
    imageOutputTokens: null,
    contextTokens: 10_400,
    contextWindow: 1_048_576,
  });
  assert.deepEqual(collect(), []);
});
