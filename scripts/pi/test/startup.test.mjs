import assert from "node:assert/strict";
import children from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import test from "node:test";
import { startupTime } from "../startup.mjs";
import { setEnv, tempDir, writeFiles } from "../testkit/files.mjs";

function simulate(t, output) {
  const calls = [];
  const stub = t.mock.method(children, "spawnSync", (_command, _args, options) => {
    calls.push(options);
    return { status: 0, stdout: output, stderr: "", output: [null, output, "", ""] };
  });
  syncBuiltinESMExports();
  t.after(() => {
    stub.mock.restore();
    syncBuiltinESMExports();
  });
  return calls;
}

for (const output of ["", "plugin log\n3", "NaN", "0"])
  test("stdout is not a startup measurement: " + JSON.stringify(output), (t) => {
    simulate(t, output);
    assert.throws(() => startupTime(tempDir(t), 1), /measurement/);
  });
test("startup inherits neither a session nor a home and has a deadline", (t) => {
  setEnv(t, { PI_SESSION_ID: "fixture", REX_BLOCK: "block:fake" });
  const calls = simulate(t, "7");
  try {
    startupTime(tempDir(t), 1);
  } catch {}
  const { env, timeout, cwd } = calls[0];
  assert.equal(env.PI_SESSION_ID, undefined);
  assert.equal(env.REX_BLOCK, undefined);
  assert.notEqual(env.HOME, process.env.HOME);
  assert.notEqual(cwd, process.cwd());
  assert.ok(timeout > 0);
  assert.match(env.NODE_OPTIONS, /guard\.mjs/);
});

test("only a verified extension produces a timing, even when it logs to stdout", (t) => {
  const tool = writeFiles(tempDir(t), { "index.ts": 'export default function sample() {console.log("startup!");}' });
  const ms = startupTime(tool, 1);
  assert.ok(Number.isFinite(ms) && ms > 0);
  assert.throws(() => startupTime(tempDir(t), 1), /not loaded|not found|ENOENT/i);
});
