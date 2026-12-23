import assert from "node:assert/strict";
import test from "node:test";
import { ClientFlow } from "../../src/dashboard/client-flow.ts";

const LIMIT = 256 * 1024;
const INTERVAL_MS = 1000;

/** Ten simulated seconds of 4 KB deltas every 16 ms to a client reading `bytesPerMs`, starting behind; counts the snapshots it gets. */
function simulate({ bytesPerMs, snapshotBytes }) {
  let now = 0;
  const flow = new ClientFlow(LIMIT, INTERVAL_MS, () => now);
  let backlog = LIMIT + 1;
  assert.equal(flow.acceptDelta(backlog), false);
  let snapshots = 0;
  let deltas = 0;
  for (; now < 10_000; now += 16) {
    const before = backlog;
    backlog = Math.max(0, backlog - bytesPerMs * 16);
    if (before > 0 && backlog === 0) flow.drained();
    if (flow.resyncNeeded) {
      if (flow.resyncDelay(backlog) === 0) {
        backlog += snapshotBytes;
        flow.sentSnapshot(snapshotBytes);
        snapshots++;
      }
    } else if (flow.acceptDelta(backlog)) {
      backlog += 4096;
      deltas++;
    }
  }
  return { snapshots, deltas };
}

test("a client that catches up gets one snapshot, even one larger than the backlog limit, and then every delta", () => {
  const { snapshots, deltas } = simulate({ bytesPerMs: 2000, snapshotBytes: 600 * 1024 });
  assert.equal(snapshots, 1);
  assert.ok(deltas > 600, `${deltas} deltas`);
});

test("a client slower than the stream gets at most one snapshot per interval", () => {
  const { snapshots } = simulate({ bytesPerMs: 100, snapshotBytes: 600 * 1024 });
  assert.ok(snapshots >= 1 && snapshots <= 10, `${snapshots} snapshots in 10 s`);
});
