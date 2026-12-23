import assert from "node:assert/strict";
import test from "node:test";
import { agentFolder } from "../support/extension.mjs";
import { metricsSession } from "../support/session.mjs";

/** A print run with one reply, and what it wrote while it shut down. */
async function printRun(t, options) {
  const s = await metricsSession(t, { mode: "print", ...options });
  await s.emit("session_start");
  await s.respond();
  const written = { stdout: "", stderr: "" };
  const mocks = ["stdout", "stderr"].map((name) =>
    t.mock.method(process[name], "write", (chunk) => {
      written[name] += chunk;
      return true;
    }),
  );
  try {
    await s.emit("session_shutdown");
  } finally {
    for (const { mock } of mocks) mock.restore();
  }
  return { ...written, requests: s.requests.length };
}

test("a print run ends with a summary on stderr when the flag or the setting asks for it, and stdout stays the answer's", async (t) => {
  const flag = await printRun(t, { flags: { "metrics-summary": true } });
  assert.equal(flag.stdout, "");
  assert.match(flag.stderr, /^Pi Metrics · 1 requests · mean TTFT\(obs\) 700ms/);
  assert.match(flag.stderr, /IN 120 · OUT 40 · CACHE R 80 W 5 · COST \$0\.005/);
  agentFolder(t, { config: { schema: 1, summary: { print: true } } });
  const setting = await printRun(t);
  assert.equal(setting.stdout, "");
  assert.match(setting.stderr, /^Pi Metrics · 1 requests/);
});

test("without being asked a print run writes nothing of its own, and still records its request", async (t) => {
  assert.deepEqual(await printRun(t), { stdout: "", stderr: "", requests: 1 });
});
