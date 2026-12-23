import assert from "node:assert/strict";
import { basename } from "node:path";
import test from "node:test";
import { readmes, referenceGaps } from "../../../../scripts/pi/rules/docs.mjs";
import { recordingPi } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { setEnv, tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import piNotify from "../../src/extension.ts";
import { SETTINGS } from "../../src/settings.ts";
import { PLUGIN } from "../support/notify.mjs";

for (const readme of readmes(PLUGIN)) {
  test(`${basename(readme)} names every setting with its default, and every subcommand`, async (t) => {
    setEnv(t, { PI_CODING_AGENT_DIR: tempDir(t) });
    const host = recordingPi();
    piNotify(host.pi);
    const verbs = await host.commands.get("notify").getArgumentCompletions("");
    const subcommands = verbs.map(({ value }) => value.trim());
    assert.deepEqual(referenceGaps(readme, { settings: SETTINGS, command: "notify", subcommands }), []);
  });
}
