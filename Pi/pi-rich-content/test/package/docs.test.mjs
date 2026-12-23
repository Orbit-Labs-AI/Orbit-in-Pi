import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readmes, referenceGaps } from "../../../../scripts/pi/rules/docs.mjs";
import { recordingPi } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { tempDir, setEnv } from "../../../../scripts/pi/testkit/files.mjs";
import richContent from "../../src/extension.ts";
import { IDENTITY } from "../../src/identity.ts";
import { createSettings } from "../../src/settings.ts";
import { toolDir } from "../support/pi.mjs";

test("both guides cover the registered commands and the defaults of every setting", async (t) => {
  const dir = tempDir(t);
  setEnv(t, { PI_CODING_AGENT_DIR: dir });
  const host = recordingPi();
  richContent(host.pi);
  const command = IDENTITY.command;
  const verbs = await host.commands.get(command).getArgumentCompletions("");
  const subcommands = verbs.map((item) => item.value);
  const { schema: settings } = createSettings(dir);
  for (const path of readmes(toolDir)) {
    assert.deepEqual(referenceGaps(path, { command, settings, subcommands }), [], path);
  }
});

test("translated installation and command examples match the English guide", () => {
  const examples = readmes(toolDir).map((file) =>
    [...readFileSync(file, "utf8").matchAll(/^```(?:sh|text)\n([\s\S]*?)^```/gm)].map((match) => match[1]),
  );
  assert.deepEqual(examples[1], examples[0]);
});
