import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import test from "node:test";
import { RUNNER as PROGRAM, RunningTask } from "../../src/tasks/running.ts";
import { isRunner } from "../../src/terminal/processes.ts";
import { TmuxServer } from "../../src/terminal/tmux.ts";

const RUNNER = 99_991;
function setup(t) {
  const state = { alive: true, now: 10_000, pid: RUNNER, signals: [], closed: 0, stop: 0 };
  const current = Date.now;
  t.mock.method(Date, "now", () => current() + state.now);
  t.mock.method(process, "kill", (pid, signal) => {
    if (signal === 0) {
      if (pid === -RUNNER && state.groupGone) throw Object.assign(new Error("gone"), { code: "ESRCH" });
      if (pid === RUNNER && !state.alive)
        throw Object.assign(Error("gone"), { code: state.inaccessible ? "EPERM" : "ESRCH" });
      return true;
    }
    state.signals.push([pid, signal]);
    state.sent?.(signal);
    return true;
  });
  const terminal = {
    leader: async () => state.pid,
    exists: async () => !!state.pid,
    close: async () => {
      state.closed++;
      state.pid = undefined;
    },
  };
  const record = {
    taskId: "fixture",
    folder: "/not-this-task",
    requestStop: () => {
      state.stop++;
    },
    ended: false,
    meta: async () => undefined,
    finish: () => {
      record.ended = true;
    },
  };
  return { state, task: new RunningTask(record, terminal, RUNNER) };
}

test("disappearance cannot authorize a signal to a live PID recycled outside the terminal", async (t) => {
  const { state, task } = setup(t);
  state.now += 61_000;
  state.pid = undefined;
  assert.equal(await task.isRunning(), false);
  await task.endRest();
  assert.deepEqual(state.signals, []);
});

test("only the runner of this very task counts as its runner, not another process that leads a group", async (t) => {
  const leader = async (...args) => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", ...args], { detached: true });
    t.after(() => child.kill("SIGKILL"));
    await once(child, "spawn");
    return child.pid;
  };
  const runner = await leader(PROGRAM, "/my project/bg_1");
  assert.equal(await isRunner(runner, PROGRAM, "/my project/bg_1"), true);
  assert.equal(await isRunner(runner, PROGRAM, "/my project/bg_2"), false);
  assert.equal(await isRunner(await leader("/my project/bg_1"), PROGRAM, "/my project/bg_1"), false);
});

test("a recently cached PID cannot authorize stopping a replacement terminal", async (t) => {
  const { state, task } = setup(t);
  state.pid++;
  await assert.rejects(task.stop("cancelled", true), /changed|replaced/);
  assert.deepEqual([state.signals, state.closed, state.stop], [[], 0, 0]);
});

test("checking that a session exists does not renew the old runner's lease", async (t) => {
  const { state, task } = setup(t);
  state.now += 65_000;
  state.pid++;
  await task.isRunning();
  state.alive = false;
  state.now += 60_000;
  await task.endRest();
  assert.deepEqual(state.signals, []);
});

test("a group that acquires a new live leader during the grace period is not escalated", async (t) => {
  const { state, task } = setup(t);
  state.pid = undefined;
  state.alive = false;
  state.sent = () => {
    state.alive = true;
  };
  await task.endRest();
  assert.deepEqual(state.signals, [[-RUNNER, "SIGTERM"]]);
});

test("tmux must name exactly one valid process before it can be used as a group leader", async () => {
  const server = new TmuxServer("test");
  const terminal = server.terminal("fixture");
  for (const output of ["723junk", "732\n123\n", "4294967297", "1"]) {
    server.run = async () => output;
    assert.equal(await terminal.leader(), undefined);
  }
});

test("a runner that obeyed the stop at the gate can leave no group to signal", async (t) => {
  const { state, task } = setup(t);
  state.sent = () => {
    state.alive = false;
    state.groupGone = true;
    state.pid = undefined;
    throw Object.assign(new Error("group vanished"), { code: "EPERM" });
  };
  await task.stop("cancelled", true);
  assert.equal(task.record.ended, true);
  assert.deepEqual(state.signals, [[-RUNNER, "SIGTERM"]]);
});

test("a refused group stop cannot pass as a completed shutdown", async (t) => {
  const { state, task } = setup(t);
  state.sent = () => {
    throw Object.assign(Error("permission denied"), { code: "EPERM" });
  };
  await assert.rejects(task.stop("quit", true), /permission denied/);
  assert.equal(state.closed, 0);
});

test("an inaccessible positive PID is not proof that a group is orphaned", async (t) => {
  const { state, task } = setup(t);
  state.pid = undefined;
  state.alive = false;
  state.inaccessible = true;
  await task.endRest();
  assert.deepEqual(state.signals, []);
});
