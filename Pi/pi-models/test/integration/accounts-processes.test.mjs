import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { cleanUp } from "../../../../scripts/pi/testkit/cleanup.mjs";
import { readJson, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { CHANNELS } from "../support/accounts.mjs";

const PROCESS = fileURLToPath(new URL("../support/pi-process.mjs", import.meta.url));

test("several Pi processes that start at once move accounts a single time, and each account they save is kept", async (t) => {
  const agentDir = writeFiles(tempDir(t), {
    "pi-metrics/config.json": { schema: 1, footer: { enabled: false }, accounts: { channels: CHANNELS } },
    "pi-models/config.json": { schema: 1, decisions: { timeoutSec: 45 } },
  });
  const numbers = [2, 3, 4, 5, 6, 7];
  const children = numbers.map((number) => fork(PROCESS, [agentDir, String(number)], { execArgv: [] }));
  cleanUp(t, () => {
    for (const child of children) if (child.exitCode === null) child.kill();
  });
  const options = { signal: AbortSignal.timeout(10000) };
  const receive = () => Promise.all(children.map((child) => once(child, "message", options)));
  const ready = await receive();
  assert.ok(ready.every(([message]) => message === "ready"));
  const results = receive();
  const exits = Promise.all(children.map((child) => once(child, "exit", options)));
  for (const child of children) child.send("start");
  const [replies, statuses] = await Promise.all([results, exits]);
  const notes = replies.flatMap(([messages]) => messages);
  assert.ok(statuses.every(([code]) => code === 0));
  assert.equal(notes.length, 1, notes.join("\n"));
  const { decisions, accounts } = readJson(join(agentDir, "pi-models/config.json"));
  assert.deepEqual(decisions, { timeoutSec: 45 });
  const expected = [...CHANNELS.map(({ id }) => id), ...numbers.map((number) => `deepseek-api-${number}`)];
  assert.deepEqual(accounts.channels.map(({ id }) => id).toSorted(), expected.toSorted());
  assert.deepEqual(readJson(join(agentDir, "pi-metrics/config.json")), { schema: 1, footer: { enabled: false } });
});
