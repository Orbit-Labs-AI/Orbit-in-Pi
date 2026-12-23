import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import test from "node:test";
import { readmes } from "../../../../scripts/pi/rules/docs.mjs";
import { ENTRY } from "../../src/contract/entries.ts";
import { AGENT_EVENT, AGENT_EVENT_V2 } from "../../src/contract/observation.ts";
import { QUOTA_EVENT } from "../../src/contract/quota-report.ts";
import { PLUGIN } from "../support/pi.mjs";

for (const readme of readmes(PLUGIN)) {
  test(`${basename(readme)} names every kind of entry the package writes into a session`, () => {
    const text = readFileSync(readme, "utf8");
    const { requestV1: _readOnly, ...entries } = ENTRY;
    const written = [...Object.values(entries), AGENT_EVENT, AGENT_EVENT_V2, QUOTA_EVENT];
    assert.deepEqual(
      written.filter((name) => !text.includes(name)),
      [],
    );
  });
}
