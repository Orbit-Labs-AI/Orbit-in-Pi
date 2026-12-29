import assert from "node:assert/strict";
import test from "node:test";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { Alert } from "../../src/alert.ts";
import { IDENTITY } from "../../src/identity.ts";
import { SettingsStore } from "../../src/kit/settings/store.ts";
import { SETTINGS } from "../../src/settings.ts";
import { DONE, onSystem } from "../support/notify.mjs";

/** An alert that records what it would do, with these settings. */
function alert(t, settings = {}) {
  onSystem(t);
  const store = new SettingsStore(SETTINGS, { agentDir: tempDir(t), identity: IDENTITY, env: {} }).load();
  for (const [key, value] of Object.entries(settings)) store.set(key, value);
  const seen = { words: undefined, rings: 0 };
  const exec = async (_command, [, ...words]) => {
    seen.words = words;
    return DONE;
  };
  const sender = new Alert(exec, store, () => (seen.rings += 1));
  return { seen, send: (place = {}) => sender.send("Text", { cwd: "/work/app", mode: "tui", ...place }) };
}

test("the settings are the options of the program", async (t) => {
  for (const [settings, options] of [
    [{}, ["--mode", "banner", "--sound", "Glass"]],
    [{ "alert.sound": "none" }, ["--mode", "banner"]],
    [{ "alert.mode": "dialog", "dialog.seconds": 60 }, ["--mode", "dialog", "--timeout", "60", "--sound", "Glass"]],
    [{ "alert.mode": "both", "alert.sound": "Ping" }, ["--mode", "both", "--timeout", "15", "--sound", "Ping"]],
    [{ "alert.mode": "silent" }, ["--mode", "silent", "--sound", "Glass"]],
  ]) {
    const { seen, send } = alert(t, settings);
    await send();
    assert.deepEqual(seen.words, [...options, "--title=Pi · app", "--", "Text"]);
  }
});

test("without anything to show or play no program starts", async (t) => {
  const { seen, send } = alert(t, { "alert.mode": "silent", "alert.sound": "none", "alert.bell": true });
  assert.equal((await send()).action, "bell");
  assert.deepEqual(seen, { words: undefined, rings: 1 });
});

test("the bell rings in the terminal, never into the protocol of an RPC session", async (t) => {
  const { seen, send } = alert(t, { "alert.bell": true });
  await send({ mode: "rpc" });
  assert.equal(seen.rings, 0);
  await send();
  assert.equal(seen.rings, 1);
});

test("a folder's name is a title, whatever it holds", async (t) => {
  for (const [cwd, title] of [
    ["/", "Pi · /"],
    ['/work/--mode=dialog; $(false) "quoted"\\\n完成', 'Pi · --mode=dialog; $(false) "quoted"\\\n完成'],
  ]) {
    const { seen, send } = alert(t);
    await send({ cwd });
    assert.equal(seen.words.at(-3), `--title=${title}`);
  }
});

test("a sound is found however it is typed", () => {
  const parse = (name) => SETTINGS["alert.sound"].parse(name);
  assert.deepEqual(["glass", "SUBMARINE", "None", "../etc"].map(parse), ["Glass", "Submarine", "none", undefined]);
});

test("a failed bell does not prevent a requested banner or escape settlement", async (t) => {
  onSystem(t);
  const settings = new SettingsStore(SETTINGS, { agentDir: tempDir(t), identity: IDENTITY }).load();
  settings.set("alert.bell", true);
  let count = 0;
  const sender = new Alert(
    async () => {
      count++;
      return DONE;
    },
    settings,
    () => {
      throw Error("broken terminal");
    },
  );
  const answer = await sender.send("Text", { cwd: "/work", mode: "tui" });
  assert.equal(count, 1);
  assert.match(answer.problem, /bell/i);
});
