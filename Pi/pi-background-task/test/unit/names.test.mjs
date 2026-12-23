import assert from "node:assert/strict";
import test from "node:test";
import { isAlive, pidOf } from "../../src/protocol.mjs";
import { instanceStart, isTaskId, newInstanceId, newTaskId, sessionName, socketName } from "../../src/records/names.ts";

test("the id of a Pi process tells when it started and which process it is", () => {
  const before = Date.now();
  const id = newInstanceId();
  assert.match(id, /^run_\d{8}T\d{9}_p\d+_[0-9a-f]{6}$/);
  assert.equal(pidOf(id), process.pid);
  assert.ok(instanceStart(id) >= before && instanceStart(id) <= Date.now());
  assert.equal(instanceStart("run_20260908T123456789_p123_ab12cd"), Date.UTC(2026, 8, 8, 12, 34, 56, 789));
  for (const foreign of ["evil", "run_x_p1_y", "run_x_p99999999999999999999_y"])
    assert.equal(pidOf(foreign), undefined);
});

test("only ids this package makes count, and what tmux gets from them needs no quoting", () => {
  assert.ok(isTaskId(newTaskId()));
  for (const wrong of ["bg_short", "../../etc", `${newTaskId()}/..`, `x${newTaskId()}`])
    assert.equal(isTaskId(wrong), false);
  assert.match(sessionName(newTaskId()), /^pi-bg_[0-9a-f]{32}$/);
  assert.equal(socketName("run_20260908T123456789_p123_ab12cd"), "pi-bg-run_20260908T123456789_p123_ab12cd");
  assert.equal(socketName("a b/c;rm -rf ~"), "pi-bg-a-b-c-rm--rf--");
});

test("a process of another user counts as gone: no Pi and no runner of this user can be it", (t) => {
  assert.equal(isAlive(process.pid), true);
  assert.equal(isAlive(99_999_991), false);
  t.mock.method(process, "kill", () => {
    throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
  });
  assert.equal(isAlive(1), false);
});
