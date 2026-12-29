import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as pause } from "node:timers/promises";
import { recordingContext, recordingPi } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { pluginEntry } from "../../src/entry.ts";
import { sample } from "../support/sample.mjs";

const never = () => new Promise(() => {});

/** Plugins as Pi loads them, one for each way to stop, and how long Pi waits for all of them. */
function plugins(t, ...stops) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const dir = tempDir(t);
  const { pi, emit } = recordingPi();
  for (const stop of stops) pluginEntry(sample(dir), (plugin) => plugin.on("session_shutdown", stop))(pi);
  return async (reason, patienceMs = 20_000) => {
    const start = Date.now();
    let ended = false;
    const over = emit("session_shutdown", { reason }, recordingContext(dir).ctx).finally(() => (ended = true));
    over.catch(() => undefined);
    while (!ended && Date.now() - start < patienceMs) {
      await pause();
      if (!ended) t.mock.timers.tick(10);
    }
    if (ended) await over;
    return ended ? Date.now() - start : undefined;
  };
}

test("time spent by one plugin comes out of the shared wait even if only a later one hangs", async (t) => {
  const asked = [];
  const first = () => new Promise((done) => setTimeout(() => done(asked.push("first")), 1200));
  const hangs = () => {
    asked.push("second");
    return never();
  };
  const last = async () => {
    await Promise.resolve();
    asked.push("signals sent");
  };
  const waited = await plugins(t, first, hangs, last)("quit");
  assert.equal(waited, 2000);
  assert.deepEqual(asked, ["first", "second", "signals sent"], "even the last handler gets to start cleanup");
});

test("a stalled handler in any position cannot extend the deadline, even when every plugin stalls", async (t) => {
  const seen = [];
  let stuck;
  const steps = Array.from({ length: 7 }, (_, index) => async () => {
    await Promise.resolve();
    seen.push(index);
    if (index === stuck || stuck === "all") await never();
  });
  const end = plugins(t, ...steps);
  for (stuck of [...steps.keys(), "all"]) {
    seen.length = 0;
    const waited = await end("quit");
    assert.equal(waited, 2000, `stall at ${stuck}`);
    assert.deepEqual(seen, [...steps.keys()]);
  }
});

test("nobody waits longer than the plugins need, and each quit has its own two seconds", async (t) => {
  let slow = 300;
  const end = plugins(t, () => new Promise((done) => setTimeout(done, slow)));
  assert.ok((await end("quit")) < 400);
  slow = 1500;
  assert.ok((await end("quit")) >= 1500, "another session of the same process");
});

test("a session that only changes waits until its plugins have cleaned up", async (t) => {
  assert.equal(await plugins(t, never)("reload"), undefined);
});

test("a plugin that fails at the end is reported to Pi, not swallowed", async (t) => {
  const end = plugins(t, () => Promise.reject(new Error("could not stop")));
  await assert.rejects(end("quit"), /could not stop/);
});
