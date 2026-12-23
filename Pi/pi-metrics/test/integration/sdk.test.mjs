import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { openFauxSession } from "../../../../scripts/pi/testkit/sdk.mjs";
import { openEngine } from "../support/engine.mjs";
import { FREE, tokens } from "../support/pricing.mjs";

const INDEX = fileURLToPath(new URL("../../index.ts", import.meta.url));
const settings = () => SettingsManager.inMemory({ compaction: { enabled: false }, cacheWarming: "off" });
const spent = (input, output, total) =>
  tokens({ input, output, cacheRead: 10 * input, cacheWrite: 7, cost: { ...FREE, total } });

test("a program that disposes of its session in the middle of an answer is left with no timer and no error", async (t) => {
  const dir = tempDir(t);
  const { setInterval: start, clearInterval: stop } = globalThis;
  const timers = new Set();
  t.mock.method(globalThis, "setInterval", (...args) => {
    const timer = start(...args);
    timers.add(timer);
    return timer;
  });
  t.mock.method(globalThis, "clearInterval", (timer) => {
    timers.delete(timer);
    stop(timer);
  });
  const { session, faux, errors } = await openFauxSession(dir, dir, settings(), SessionManager.inMemory(dir), [INDEX]);
  faux.setResponses([fauxAssistantMessage("An answer in several pieces, of which only the first is read.")]);
  const counted = await new Promise((resolve) => {
    session.subscribe(({ type }) => {
      if (type !== "message_update") return;
      const before = timers.size;
      session.dispose();
      resolve([before, timers.size]);
    });
    void session.prompt("Go.").catch(() => undefined);
  });
  assert.deepEqual(counted, [1, 0]);
  assert.deepEqual(errors, []);
});

test("what a session used is what Pi itself counts, on all its branches", async (t) => {
  const dir = tempDir(t);
  const sm = SessionManager.inMemory(dir);
  const s = openEngine(t, { sessionManager: sm });
  const first = s.reply("one", {}, { usage: spent(100, 20, 0.5) });
  s.result("call", "subagent", { usage: spent(30, 5, 0.25) });
  s.sm.appendUsage("cache_warm", "anthropic", "claude-sonnet-4-5", spent(1, 1, 0.01));
  sm.branch(first);
  s.reply("two", {}, { usage: spent(200, 40, 1) });
  s.sm.appendCompaction("summary", first, 100, undefined, false, spent(50, 10, 0.125));
  const { session } = await openFauxSession(dir, dir, settings(), sm, []);
  t.after(() => session.dispose());
  const { tokens: counted, cost } = session.getSessionStats();
  const { nativeTotals } = s.view.telemetry;
  const { input, output, cacheRead, cacheWrite } = nativeTotals;
  assert.deepEqual(
    { input, output, cacheRead, cacheWrite },
    {
      input: counted.input,
      output: counted.output,
      cacheRead: counted.cacheRead,
      cacheWrite: counted.cacheWrite,
    },
  );
  assert.deepEqual([input, output, nativeTotals.cost, nativeTotals.cost], [381, 76, 1.885, cost]);
});
