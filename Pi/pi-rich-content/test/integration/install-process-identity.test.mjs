import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { test } from "node:test";
import { runInstallCommand } from "../../src/setup/process.ts";

// Only synthetic process tables and signal recording: never spawn or signal a real PID.
function fixture(t) {
  const root = 90000001;
  const started = "Sun Oct 18 10:00:00 2026";
  const f = {
    root,
    signals: [],
    direct: [],
    unavailable: false,
    rows: [
      { pid: root, parent: process.pid, group: root, started },
      { pid: root + 1, parent: root, group: root + 1, started },
      { pid: root + 2, parent: root, group: root, started },
      { pid: root + 3, parent: root, group: root + 3, started },
    ],
  };
  const child = Object.assign(new EventEmitter(), {
    pid: root,
    exitCode: null,
    signalCode: null,
    kill(signal) {
      f.direct.push(signal);
      return true;
    },
  });
  t.mock.method(childProcess, "spawn", () => child);
  t.mock.method(childProcess, "execFileSync", (command, args) => {
    assert.equal(command, "/bin/ps");
    assert.equal(args[0], "-axo");
    if (f.unavailable) throw new Error("Synthetic unavailable process inspection");
    const identity = args[1].includes("lstart");
    return f.rows.map((row) => `${row.pid} ${row.parent} ${row.group}${identity ? ` ${row.started}` : ""}`).join("\n");
  });
  t.mock.method(process, "kill", (pid, signal) => {
    f.signals.push([pid, signal]);
    return true;
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  f.controller = new AbortController();
  f.job = runInstallCommand("synthetic-command", [], { signal: f.controller.signal, timeout: 5000 });
  f.close = () => {
    child.exitCode = 0;
    child.emit("close", 0);
  };
  return f;
}

for (const phase of ["escalation", "launcher close"]) {
  for (const change of ["recycled", "missing", "changed group"]) {
    test(`cancellation rejects ${change} identities before ${phase}, not trusting cached PID/group numbers`, async (t) => {
      const f = fixture(t);
      f.controller.abort();
      assert.ok(f.signals.some(([pid, signal]) => pid === -(f.root + 1) && signal === "SIGINT"));
      f.signals.length = 0;
      // Invalidate the root, a detached group leader, and an individual PID.
      // One genuinely surviving, reparented descendant must still be cancelled.
      for (const row of f.rows) {
        row.parent = 1;
        if (row.pid === f.root + 3) continue;
        if (change === "recycled") row.started = "Sun Oct 18 10:00:02 2026";
        if (change === "changed group") row.group = f.root + 100;
      }
      if (change === "missing") f.rows = f.rows.filter((row) => row.pid === f.root + 3);
      if (phase === "escalation") t.mock.timers.tick(1000);
      f.close();
      assert.deepEqual(await f.job, { code: 0, killed: true });
      assert.ok(
        f.signals.some(([pid, signal]) => pid === -(f.root + 3) && signal === "SIGKILL"),
        "A verified surviving descendant must still be cancelled",
      );
      assert.ok(
        f.signals.every(([pid]) => Math.abs(pid) === f.root + 3),
        "An unverified root, process group or individual PID must never be signalled",
      );
    });
  }
}

test("missing process metadata never authorizes cached group/descendant signals", async (t) => {
  const f = fixture(t);
  f.controller.abort();
  f.signals.length = 0;
  f.unavailable = true;
  t.mock.timers.tick(1000);
  assert.deepEqual(f.direct, ["SIGKILL"], "Only the still-live direct ChildProcess may receive fallback cancellation");
  f.close();
  assert.deepEqual(await f.job, { code: 0, killed: true });
  assert.deepEqual(f.signals, [], "No cached numeric PID/group can be trusted without fresh metadata");
  assert.deepEqual(f.direct, ["SIGKILL"], "The closed child handle must not be signalled again");
});
