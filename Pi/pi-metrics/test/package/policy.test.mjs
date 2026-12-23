import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkTool, formatViolations } from "../../../../scripts/pi/policy.mjs";

test("the package follows every repository rule for Pi tools", () => {
  const violations = checkTool(fileURLToPath(new URL("../..", import.meta.url)));
  assert.deepEqual(violations, [], formatViolations(violations));
});
