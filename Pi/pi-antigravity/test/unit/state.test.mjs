import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { setEnv, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { acpLogFile, sweepAcpLogs } from "../../src/pool/logs.ts";
import { allowStateWrites, editState, freezeStateWrites, writeState } from "../../src/state/files.ts";
import { acpLogsDir } from "../../src/state/paths.ts";
import { saveText } from "../../src/state/saved-texts.ts";

test("a log that has grown too long is set aside over the one before", (t) => {
  setEnv(t, { PI_CODING_AGENT_DIR: tempDir(t) });
  const file = acpLogFile("strict", "antigravity-1");
  assert.equal(file, join(acpLogsDir(), "acp-antigravity-1-strict.log"));
  writeFileSync(file, "short");
  acpLogFile("strict", "antigravity-1");
  assert.equal(existsSync(`${file}.prev`), false);
  for (const letter of ["A", "B"]) {
    writeFileSync(file, letter.repeat(2 * 1024 * 1024 + 1));
    acpLogFile("strict", "antigravity-1");
    assert.equal(existsSync(file), false);
    assert.equal(readFileSync(`${file}.prev`, "utf8")[0], letter);
  }
});

test("the logs of accounts that are gone are removed, unless no account is known at all", (t) => {
  const agent = tempDir(t);
  const kept = ["acp-antigravity-1-strict.log", "acp-antigravity-1-strict.log.prev", "other.txt"];
  const left = ["acp-antigravity-3-orchestration.log", "acp-antigravity-3-strict.log.prev", "acp-strict.log"];
  writeFiles(acpLogsDir(agent), Object.fromEntries([...kept, ...left].map((name) => [name, "log"])));
  sweepAcpLogs([], agent);
  assert.equal(readdirSync(acpLogsDir(agent)).length, 6);
  sweepAcpLogs(["antigravity-1", "antigravity-2"], agent);
  assert.deepEqual(readdirSync(acpLogsDir(agent)).sort(), kept);
});

test("once an uninstall begins, nothing that is still running brings the state folder back", (t) => {
  t.after(allowStateWrites);
  const folder = join(tempDir(t), "pi-antigravity");
  freezeStateWrites();
  writeState(join(folder, "models-cache.json"), {});
  editState(join(folder, "sessions.json"), () => ({}));
  assert.match(saveText("text", "id", join(folder, "spill")).error, /uninstalled/);
  assert.equal(acpLogFile("strict", "antigravity-1"), "/dev/null");
  assert.equal(existsSync(folder), false);
  allowStateWrites();
  writeState(join(folder, "models-cache.json"), {});
  assert.equal(existsSync(dirname(join(folder, "models-cache.json"))), true);
});
