import assert from "node:assert/strict";
import { basename } from "node:path";
import test from "node:test";
import { readmes, referenceGaps } from "../../../../scripts/pi/rules/docs.mjs";
import { SETTINGS } from "../../src/settings.ts";
import { PLUGIN } from "../support/pi.mjs";
import { session } from "../support/session.mjs";

for (const readme of readmes(PLUGIN)) {
  test(`${basename(readme)} names every setting with its default, and every subcommand`, async (t) => {
    const { complete } = await session(t);
    const gaps = referenceGaps(readme, { settings: SETTINGS, command: "bg", subcommands: await complete("") });
    assert.deepEqual(gaps, []);
  });
}
