import assert from "node:assert/strict";
import test from "node:test";
import { metricsSession } from "../support/session.mjs";

const QUOTA = "orbit.pi-metrics.quota.v1";
const report = (minute, hours, week) => ({
  version: 1,
  source: "pi-antigravity",
  sessionId: "test-session",
  provider: "antigravity-1",
  observedAt: `2000-01-01T12:${minute}:00.000Z`,
  groups: [
    {
      name: "Gemini Models",
      models: ["gemini-4-neon", "gemini-4-carbon"],
      buckets: [
        { id: "gemini-5h", window: "5h", remainingFraction: hours, resetAt: "2000-01-01T15:00:00.000Z" },
        { id: "gemini-weekly", window: "weekly", remainingFraction: week, resetAt: "2000-01-08T12:00:00.000Z" },
      ],
    },
    {
      name: "Claude and GPT models",
      models: ["claude-opus-5-5"],
      buckets: [{ id: "3p-5h", window: "5h", remainingFraction: 1, resetAt: null }],
    },
  ],
});

test("an account's quota shows for the model in use, tells what it fell by, and survives a restart", async (t) => {
  const model = { provider: "antigravity-1", id: "gemini-4-neon", contextWindow: 1000 };
  const s = await metricsSession(t, { context: { model } });
  await s.emit("session_start");
  const send = (data) => s.pi.events.emit(QUOTA, data);
  send(report("00", 0.99125, 0.99625));
  assert.match(s.screen.view(), /QUOTA 5h 99\.125% · wk 99\.625%/);
  send(report("00", 0.99125, 0.99625));
  send({ ...report("01", 0.5, 0.5), sessionId: "another-session" });
  send({ ...report("01", 0.5, 0.5), prompt: "never kept" });
  assert.equal(s.saved(QUOTA).length, 1, "repeats, other sessions and unknown fields are not kept");
  send(report("05", 0.99025, 0.9962));
  assert.match(s.screen.view(), /QUOTA 5h 99\.025% · wk 99\.620%/);
  assert.match(
    await s.details(),
    /Gemini Models · 5h: 99\.025% left, resets 2000-01-01T15:00:00\.000Z · account decrease between observations 0\.100%/,
  );
  send(report("59", 1, 0.99615));
  assert.match(await s.details(), /5h: 100\.000% left.*between observations 0\.100% \(refilled in between\)/);
  assert.equal(s.saved(QUOTA).length, 3);
  await s.emit("session_start");
  assert.match(s.screen.view(), /QUOTA 5h 100\.000% · wk 99\.615%/);
});
