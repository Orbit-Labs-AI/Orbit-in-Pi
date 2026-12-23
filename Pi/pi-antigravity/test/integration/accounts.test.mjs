import assert from "node:assert/strict";
import { readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { AcpPool } from "../../src/pool/pool.ts";
import { AgySettings } from "../../src/settings.ts";
import { PiWithAgy } from "../support/pi.mjs";

test("account commands edit only the named entry, keeping skipped entries and extra fields", async (t) => {
  const first = { id: " Antigravity-1 ", label: "Old", extra: { note: "kept" } };
  const skipped = { id: "another-provider", data: true };
  const accounts = { setting: 3, list: [skipped, first, "later"] };
  const pi = await PiWithAgy.start(t, {
    settings: { accounts },
    answers: { confirm: () => true },
    model: "other/other-model",
  });
  const stored = () => pi.state("config.json").accounts;
  await pi.session.prompt("/agy accounts rename antigravity-1 New");
  const renamed = { ...first, label: "New" };
  assert.deepEqual(stored(), { ...accounts, list: [skipped, renamed, "later"] });
  await pi.session.prompt("/agy accounts add 2 Personal");
  const added = { id: "antigravity-2", label: "Personal" };
  assert.deepEqual(stored(), { ...accounts, list: [skipped, renamed, "later", added] });
  await pi.session.prompt("/agy accounts remove antigravity-1");
  assert.deepEqual(stored(), { ...accounts, list: [skipped, "later", added] });
});

test("an account cannot be added over an unreadable list", async (t) => {
  const accounts = { list: { old: true } };
  const pi = await PiWithAgy.start(t, { settings: { accounts }, accounts: [], model: "other/other-model" });
  await pi.session.prompt("/agy accounts add 1 Personal");
  assert.deepEqual(pi.state("config.json").accounts, accounts);
  assert.match(pi.ui.text, /accounts\.list/);
});

test("a removal stops when another Pi replaces the account during process shutdown", async (t) => {
  const pi = await PiWithAgy.start(t, { model: "other/other-model", answers: { confirm: () => true } });
  writeFiles(pi.accountHome(), { note: "kept" });
  const replacement = { id: "antigravity-1", label: "New", home: join(pi.root, "new") };
  const stop = AcpPool.prototype.disposeAccount;
  t.mock.method(AcpPool.prototype, "disposeAccount", async function (id) {
    await stop.call(this, id);
    new AgySettings().writeSection("accounts", { list: [replacement] });
  });
  await pi.session.prompt("/agy accounts remove antigravity-1 --purge");
  assert.deepEqual(pi.state("config.json").accounts, { list: [replacement] });
  assert.equal(readFileSync(join(pi.accountHome(), "note"), "utf8"), "kept");
  assert.match(pi.ui.text, /account changed/i);
});

for (const [command, latest] of [
  ["rename antigravity-1 Work", []],
  ["remove antigravity-1 --purge", [{ id: "antigravity-1", label: "Changed" }]],
  ["add 2 Work", [{ id: "antigravity-2", label: "Other" }]],
]) {
  test(`a change just before the locked edit is not lost to /agy accounts ${command}`, async (t) => {
    const pi = await PiWithAgy.start(t, { model: "other/other-model", answers: { confirm: () => true } });
    const update = AgySettings.prototype.updateSection;
    t.mock.method(AgySettings.prototype, "updateSection", function (name, edit) {
      update.call(new AgySettings(), "accounts", () => ({ list: latest }));
      return update.call(this, name, edit);
    });
    await pi.session.prompt(`/agy accounts ${command}`);
    assert.deepEqual(pi.state("config.json").accounts, { list: latest });
    assert.match(pi.ui.text, /changed|already exists/i);
  });
}

test("a replacement home is not purged on approval of the previous one", async (t) => {
  const pi = await PiWithAgy.start(t, {
    model: "other/other-model",
    answers: {
      confirm(title) {
        if (title.startsWith("Delete local data")) {
          renameSync(pi.accountHome(), join(pi.root, "old"));
          writeFiles(pi.accountHome(), { note: "replacement" });
        }
        return true;
      },
    },
  });
  writeFiles(pi.accountHome(), { note: "old" });
  await pi.session.prompt("/agy accounts remove antigravity-1");
  assert.equal(readFileSync(join(pi.accountHome(), "note"), "utf8"), "replacement");
  assert.doesNotMatch(pi.ui.text, /Deleted /);
});
