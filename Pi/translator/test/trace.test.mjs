import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createTraceWriter } from "../pi/trace.mjs";

const records = (path) => readFileSync(path, "utf8").trim().split("\n").map(JSON.parse);

test("write-ahead journal retains exact original before a Pi session file exists", () => {
  const dir = mkdtempSync(join(tmpdir(), "translator-journal-"));
  try {
    const sessionFile = join(dir, "session.jsonl");
    const writer = createTraceWriter({
      getSessionFile: () => sessionFile,
      getSessionId: () => "session-id",
      getLeafId: () => "prior-entry",
    });
    const original = "  请检查代码。\r\n保留原始空格\t和换行。\n";
    writer.append({ requestId: "request-1", status: "started", original });
    assert.equal(existsSync(sessionFile), false, "Never touch Pi's own session file");
    const [entry] = records(writer.path);
    assert.equal(entry.original, original);
    assert.equal(entry.status, "started");
    assert.equal(entry.sessionFile, sessionFile);
    assert.equal(entry.sessionId, "session-id");
    assert.equal(entry.parentEntryId, "prior-entry");
    assert.ok(entry.timestamp);
    writer.append({ requestId: "request-1", status: "translated", original, translated: "Please inspect the code." });
    const saved = records(writer.path);
    assert.equal(saved.length, 2);
    assert.equal(saved[0].requestId, saved[1].requestId);
    assert.equal(saved[1].translated, "Please inspect the code.");
    if (process.platform !== "win32") {
      assert.equal(statSync(writer.path).mode & 0o777, 0o600);
      assert.equal(statSync(join(dir, "prompt-translations")).mode & 0o777, 0o700);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("in-memory/no-session mode never writes a journal", () => {
  const writer = createTraceWriter({
    getSessionFile: () => undefined,
    getSessionId: () => "memory-session",
    getLeafId: () => null,
  });
  assert.equal(writer.path, undefined);
  assert.doesNotThrow(() => writer.append({ original: "你好", status: "started" }));
});
