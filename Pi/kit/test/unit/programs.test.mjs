import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, symlinkSync } from "node:fs";
import { basename, delimiter, join } from "node:path";
import test from "node:test";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { isRunning, nodeProgram, probeProcess, shellQuote } from "../../src/programs.ts";

test("a POSIX shell takes each quoted argument literally", () => {
  for (const value of ["", "a'b", "a\nb", "$(echo no)", '`x` \\ "y"'])
    assert.equal(execFileSync("/bin/sh", ["-c", `printf %s ${shellQuote(value)}`], { encoding: "utf8" }), value);
});

test("a refused signal confirms the process is alive; only ESRCH means it has gone", (t) => {
  assert.equal(isRunning(process.pid), true);
  assert.equal(isRunning(0), false);
  let code = "EPERM";
  t.mock.method(process, "kill", () => {
    throw Object.assign(new Error(), { code });
  });
  assert.equal(isRunning(process.pid), true);
  code = "ESRCH";
  assert.equal(probeProcess(-process.pid), "dead");
  code = "EINVAL";
  assert.equal(probeProcess(process.pid), "unknown");
});

test("helpers use Pi's Node, or the first executable Node on PATH after an upgrade or under standalone Pi", (t) => {
  const root = tempDir(t);
  const node = basename(process.execPath);
  mkdirSync(join(root, "directory", node), { recursive: true });
  symlinkSync(process.execPath, join(root, node));
  const path = ["/missing", join(root, "directory"), root].join(delimiter);
  const execPath = process.execPath;
  assert.equal(nodeProgram({ execPath, bun: false, path }), execPath);
  assert.equal(nodeProgram({ execPath: "/gone/node", bun: false, path }), join(root, node));
  assert.equal(nodeProgram({ execPath, bun: true, path }), join(root, node));
  assert.throws(() => nodeProgram({ execPath, bun: true, path: "/missing" }), /Node.js/);
});
