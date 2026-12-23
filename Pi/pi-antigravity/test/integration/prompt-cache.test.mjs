import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promptCacheReport } from "../../../../scripts/pi/prompt-cache.mjs";

test("an installed Pi Antigravity leaves other models' prompt cache alone: Pi keeps it warm and every request reads the one before", async () => {
  const report = await promptCacheReport([fileURLToPath(new URL("../../index.ts", import.meta.url))]);
  assert.deepEqual(report, { warming: { state: "scheduled", reason: undefined }, lost: [0, 0], errors: [] });
});
