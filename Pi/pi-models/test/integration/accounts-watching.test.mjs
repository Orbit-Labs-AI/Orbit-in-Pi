import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs, { symlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import test from "node:test";
import { cleanUp } from "../../../../scripts/pi/testkit/cleanup.mjs";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { AuthWatcher } from "../../src/host/auth-watcher.ts";
import { apiKey, oauth } from "../support/accounts.mjs";
import { openAccounts } from "../support/registered.mjs";

test("sibling accounts share one catalog read, and a token rotation needs no catalog or selector refresh", async (t) => {
  const channels = Array.from({ length: 12 }, (_, index) => ({
    id: "deepseek-api-" + (index + 2),
    base: "deepseek",
    account: "Team " + index,
    auth: "api_key",
  }));
  const stat = t.mock.method(fs, "statSync");
  syncBuiltinESMExports();
  t.after(() => {
    stat.mock.restore();
    syncBuiltinESMExports();
  });
  const reads = () =>
    stat.mock.calls.filter(({ arguments: [path] }) => String(path).endsWith("/models-store.json")).length;
  const [first, second] = channels;
  const auth = { [first.id]: apiKey("old"), [second.id]: apiKey("other") };
  const { accounts, signIn } = await openAccounts(t, { channels, auth });
  assert.equal(reads(), 1);
  const refreshed = [];
  await accounts.start({
    refresh: async ({ providers, allowNetwork }) => {
      refreshed.push([providers, allowNetwork]);
      return { aborted: false, errors: new Map() };
    },
  });
  signIn({ ...auth, [first.id]: apiKey("rotated") });
  await accounts.apply();
  assert.equal(reads(), 1);
  assert.deepEqual(refreshed, []);
  signIn({ [first.id]: oauth("changed kind") });
  await accounts.apply();
  assert.deepEqual(refreshed, [[[first.id, second.id], false]]);
});

/** A watcher on auth.json in a folder, and how often it reported a change. */
function watching(t, folder) {
  const seen = { count: 0 };
  const watcher = new AuthWatcher(join(folder, "auth.json"), () => void seen.count++);
  cleanUp(t, () => watcher.dispose());
  return { watcher, seen };
}

test("a burst of writes to auth.json is one change, its lock and other files are none, and each session watches for itself", async (t) => {
  const changes = new Set();
  const watch = t.mock.method(fs, "watch", (_folder, _options, change) => {
    changes.add(change);
    return Object.assign(new EventEmitter(), { close: () => changes.delete(change) });
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.timers.reset();
    watch.mock.restore();
    syncBuiltinESMExports();
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const emit = (name) => {
    for (const change of changes) change("change", name);
  };
  const folder = tempDir(t);
  const [first, second] = [watching(t, folder), watching(t, folder)];
  first.watcher.start();
  second.watcher.start();
  t.mock.timers.tick(1000);
  emit("auth.json.lock");
  emit("settings.json");
  t.mock.timers.tick(1000);
  assert.deepEqual([first.seen.count, second.seen.count], [1, 1]);
  for (let i = 0; i < 5; i++) emit("auth.json");
  t.mock.timers.tick(1000);
  assert.deepEqual([first.seen.count, second.seen.count], [2, 2]);
  first.watcher.dispose();
  emit("auth.json");
  t.mock.timers.tick(1000);
  assert.equal(second.seen.count, 3);
  assert.equal(first.seen.count, 2);
});

test(
  "a sign-in stored at the moment a session starts is seen, though macOS reports none of the first milliseconds",
  { timeout: 8000 },
  async (t) => {
    const sessions = Array.from({ length: 10 }, () => {
      const folder = tempDir(t);
      const session = watching(t, folder);
      session.watcher.start();
      writeFileSync(join(folder, "auth.json"), "{}");
      return session;
    });
    await until(() => sessions.every(({ seen }) => seen.count), "every change");
  },
);

test("a sign-in in another Pi is seen where auth.json is a link to a file elsewhere", { timeout: 8000 }, async (t) => {
  const [folder, elsewhere] = [tempDir(t), tempDir(t)];
  writeFileSync(join(elsewhere, "credentials.json"), "{}");
  symlinkSync(join(elsewhere, "credentials.json"), join(folder, "auth.json"));
  const { watcher, seen } = watching(t, folder);
  watcher.start();
  await until(() => seen.count === 1, "the look after the start");
  writeFileSync(join(folder, "auth.json"), '{"deepseek": {}}');
  await until(() => seen.count > 1, "the change");
});

test("after a sign-in the file is looked at even where nothing can be watched, but not once the session ended", (t) => {
  const { watcher, seen } = watching(t, join(tempDir(t), "no-such-folder"));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  watcher.start();
  t.mock.timers.tick(1_000);
  watcher.expect();
  t.mock.timers.tick(1_000);
  assert.equal(seen.count, 2);
  watcher.expect();
  watcher.dispose();
  watcher.expect();
  t.mock.timers.tick(5_000);
  assert.equal(seen.count, 2);
});
