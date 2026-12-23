import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readJson, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { SETTINGS, wordList } from "../../src/settings.ts";
import { agentFolder, loadedExtension } from "../support/extension.mjs";

test("the words of the thinking indicator may be separated by Chinese and Japanese commas and hold no terminal sequences", () => {
  const words = SETTINGS["thinking.words"];
  assert.equal(words.parse(" Hmm,, 琢磨中、推敲中 ，Hmm"), "Hmm, 琢磨中, 推敲中");
  assert.deepEqual(wordList("Hmm, 琢磨中"), ["Hmm", "琢磨中"]);
  assert.equal(words.parse("none"), "");
  assert.equal(words.parse("a\x1b[31m"), undefined);
});

test("a config.json an earlier release wrote is read as it is, and settings are changed in place", async (t) => {
  const { configFile } = agentFolder(t, {
    config: {
      schema: 1,
      footer: { collapsed: true },
      pane: { side: "below", ratio: 50 },
      thinking: { words: "Hmm，嗯" },
    },
  });
  const metrics = loadedExtension();
  assert.equal((await metrics.run("set pane.ratio 75")).message, "pane.ratio takes a whole number from 20 to 70.");
  assert.equal((await metrics.run("set pane.side Left")).message, "pane.side = left");
  assert.deepEqual(readJson(configFile), {
    schema: 1,
    footer: { collapsed: true },
    pane: { side: "left", ratio: 50 },
    thinking: { words: "Hmm，嗯" },
  });
  assert.deepEqual(await metrics.complete("set pane.side "), [
    "set pane.side right",
    "set pane.side left",
    "set pane.side below",
  ]);
  assert.deepEqual(await metrics.complete("pane side b"), ["pane side below"]);
});

test("account channels belong to Pi Models: the command points there, and leftover channels stay for it to move", async (t) => {
  const accounts = {
    enabled: true,
    channels: [{ id: "anthropic-sub-2", base: "anthropic", auth: "oauth" }],
    labels: {},
  };
  const { configFile } = agentFolder(t, { config: { schema: 1, accounts } });
  const metrics = loadedExtension({ answers: { confirm: () => false } });
  assert.match((await metrics.run("accounts edit")).message, /Pi's \/login/);
  await metrics.run("set footer.collapsed on");
  await metrics.run("reset all");
  assert.deepEqual(readJson(configFile).accounts, accounts, "a reset leaves them alone");
  await metrics.run("uninstall");
  assert.match(metrics.record.questions.at(-1).message, /still holds account channels .* uninstalling deletes them/);
  // Pi Models moved them out while this session was open: a change here must not bring them back.
  writeFiles(configFile, { "../config.json": { schema: 1 } });
  await metrics.run("set footer.collapsed on");
  assert.deepEqual(readJson(configFile), { schema: 1, footer: { collapsed: true } });
});

test("an uninstall says that a config.json it cannot read goes with it, and no change replaces that file", async (t) => {
  const text = '{ "accounts": { "channels": [] }, // mine\n }';
  const { configFile } = agentFolder(t, { config: text });
  const metrics = loadedExtension({ answers: { confirm: () => false } });
  assert.match(
    (await metrics.run("set footer.collapsed on")).message,
    /was left as it is because it is not valid JSON/,
  );
  await metrics.run("uninstall");
  assert.match(metrics.record.questions.at(-1).message, /config\.json cannot be read \(it is not valid JSON\)/);
  assert.equal(readFileSync(configFile, "utf8"), text);
});
