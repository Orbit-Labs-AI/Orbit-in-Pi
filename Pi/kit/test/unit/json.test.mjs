import assert from "node:assert/strict";
import { readFileSync, symlinkSync, readlinkSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { editJsonFile, readJsonRecord, readJsonFile, writeFileAtomic, writeJsonAtomic } from "../../src/json.ts";

test("atomic file and JSON writers follow a dangling link, preserving the link and leaving no staging files", (t) => {
  const dir = tempDir(t);
  const link = join(dir, "config");
  symlinkSync("repo/config", link);
  writeFileAtomic(link, "{");
  assert.equal(readJsonFile(link).state, "unreadable");
  writeJsonAtomic(link, { sample: "ok" });
  assert.deepEqual(readJsonFile(link), { state: "read", value: { sample: "ok" } });
  assert.equal(readFileSync(join(dir, "repo/config"), "utf8"), '{\n  "sample": "ok"\n}\n');
  assert.equal(readlinkSync(link), "repo/config");
  assert.deepEqual(readdirSync(join(dir, "repo")), ["config"]);
});

test("a writer can observe its own replacement under the lock, but no skipped or failed write", (t) => {
  const folder = tempDir(t);
  const file = join(folder, "state.json");
  const seen = [];
  const observe = () => seen.push([readJsonRecord(file), readdirSync(folder).includes("state.json.orbit-lock")]);
  editJsonFile(file, () => ({ version: 1 }), 100, observe);
  editJsonFile(file, () => undefined, 100, observe);
  assert.throws(() => editJsonFile(file, () => ({ value: "x".repeat(200) }), 100, observe), /would exceed/);
  assert.deepEqual(seen, [[{ version: 1 }, true]]);
  assert.deepEqual(readdirSync(folder), ["state.json"]);
});

test("editing a larger host file uses its explicit budget for reading and writing", (t) => {
  const file = join(tempDir(t), "models.json");
  writeJsonAtomic(file, { other: "x".repeat(300 * 1024) });
  assert.equal(readJsonFile(file).state, "unreadable");
  assert.equal(readJsonFile(file, 512 * 1024).state, "read");
  editJsonFile(file, (current) => ({ ...current, flag: true }), 512 * 1024);
  assert.equal(readJsonRecord(file, 512 * 1024).flag, true);
});
