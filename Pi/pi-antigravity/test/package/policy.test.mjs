import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkTool } from "../../../../scripts/pi/policy.mjs";

test("the package follows every repository tool rule", () => {
  assert.deepEqual(checkTool(fileURLToPath(new URL("../..", import.meta.url))), []);
});
