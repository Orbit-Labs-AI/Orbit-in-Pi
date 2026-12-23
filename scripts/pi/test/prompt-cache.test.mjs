import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { tempDir, writeFiles } from "./support.mjs";

// The harness runs its own tests without `--import register.mjs`, so the host's packages are registered here first.
await import("../register.mjs");
const { promptCacheReport } = await import("../prompt-cache.mjs");

const extension = (t, lines) =>
  join(
    writeFiles(tempDir(t), { "index.ts": ["export default function (pi) {", ...lines, "}", ""].join("\n") }),
    "index.ts",
  );

test("without an extension Pi keeps the cache warm and every request reads the one before from it", async () => {
  assert.deepEqual(await promptCacheReport([]), {
    warming: { state: "scheduled", reason: undefined },
    lost: [0, 0],
    errors: [],
  });
});

test("an extension that writes another system prompt for each run shows up as lost prompt tokens", async (t) => {
  const path = extension(t, [
    "  let run = 0;",
    '  pi.on("before_agent_start", (event) => ({ systemPrompt: `Run ${++run}. ${event.systemPrompt}` }));',
  ]);
  const { lost, errors } = await promptCacheReport([path]);
  assert.deepEqual(errors, []);
  assert.equal(lost[0], 0, "requests of one run share its prompt");
  assert.ok(lost[1] > 0, "the next run starts with another prompt");
});

test("an extension that rewrites earlier messages shows up as lost prompt tokens within a run", async (t) => {
  const path = extension(t, [
    "  let call = 0;",
    '  pi.on("context", ({ messages }) => ({ messages: [{ role: "user", content: `Call ${++call}`, timestamp: 0 }, ...messages] }));',
  ]);
  const { lost } = await promptCacheReport([path]);
  assert.ok(
    lost.every((tokens) => tokens > 0),
    JSON.stringify(lost),
  );
});
