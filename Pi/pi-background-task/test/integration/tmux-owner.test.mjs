import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import test from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { isAlive } from "../../src/protocol.mjs";
import { TmuxServer } from "../../src/terminal/tmux.ts";
import { exitedPi } from "../support/tasks.mjs";
import { privateTmux, tmuxTasks } from "../support/tmux.mjs";

const sockets = join(privateTmux(), `tmux-${process.getuid()}`);

test("another Pi in the project reads a running task and leaves it alone", async (t) => {
  const owner = await tmuxTasks(t);
  const other = await tmuxTasks(t, { project: owner.project });
  const task = await owner.start("sleep 30");
  const { ownedByCurrentInstance, status } = await other.registry.get(task.taskId);
  assert.deepEqual([ownedByCurrentInstance, status], [false, "unknown"]);
  await assert.rejects(other.registry.stop(task.taskId), /another Pi instance/);
  await other.registry.stopAll();
  assert.equal((await owner.registry.get(task.taskId)).status, "running");
});

test("a /reload takes over the running tasks of its process", async (t) => {
  const first = await tmuxTasks(t);
  const task = await first.start("sleep 0.3; printf 'restored\\n'");
  first.registry.dispose();
  const second = await tmuxTasks(t, first);
  assert.equal(second.registry.active, true);
  assert.equal((await second.ended(task)).status, "completed");
});

test("a task whose Pi and terminal are gone reads as interrupted, and the next Pi can clear it away", async (t) => {
  const { project, registry, start } = await tmuxTasks(t, { instanceId: exitedPi("gone00") });
  const task = await start("sleep 30");
  registry.dispose();
  await new TmuxServer(task.socketName).terminal(task.sessionName).close();
  const next = await tmuxTasks(t, { project, branch: () => new Set([task.taskId]) });
  assert.equal((await next.registry.get(task.taskId)).status, "interrupted");
  assert.equal(await next.registry.clear(new Set([task.taskId])), 1);
  await assert.rejects(next.registry.get(task.taskId), /Task not found/);
});

test("a missing socket does not lose the runner, even on reload, and a stop reaches the verified group", async (t) => {
  const owner = await tmuxTasks(t);
  const task = await owner.start("echo ready; exec sleep 30");
  await owner.output(task, /ready/);
  const server = new TmuxServer(task.socketName);
  const runner = await server.terminal(task.sessionName).leader();
  const socket = join(sockets, task.socketName);
  renameSync(socket, `${socket}.hidden`);
  try {
    const { now } = Date;
    t.mock.method(Date, "now", () => now() + 61_000);
    assert.equal((await owner.registry.get(task.taskId)).status, "running");
    owner.registry.dispose();
    const next = await tmuxTasks(t, owner);
    assert.equal((await next.registry.get(task.taskId)).status, "running");
    assert.equal((await next.registry.stop(task.taskId, { force: true })).status, "cancelled");
    await until(() => !isAlive(runner), "the runner is gone");
  } finally {
    renameSync(`${socket}.hidden`, socket);
    if (isAlive(runner)) await server.terminal(task.sessionName).close();
  }
});

test("a running task whose record somebody cleaned away stays under control, and its log goes on", async (t) => {
  const { project, registry, start, output } = await tmuxTasks(t);
  const task = await start("echo before; exec cat");
  await output(task, /before/);
  rmSync(join(project, ".pi"), { recursive: true });
  await until(() => existsSync(task.logPath), "the record is back", { timeoutMs: 5000 });
  assert.equal((await registry.get(task.taskId)).status, "running");
  await registry.send(task.taskId, { text: "after", enter: true });
  await output(task, /after/);
  assert.equal((await registry.stop(task.taskId)).status, "cancelled");
  assert.doesNotMatch((await registry.logs(task.taskId)).text, /size limit/);
});

test("one inspection per server renews all the running tasks after a reload", async (t) => {
  const first = await tmuxTasks(t);
  const tasks = await Promise.all(Array.from({ length: 3 }, () => first.start("sleep 30")));
  first.registry.dispose();
  const calls = t.mock.method(TmuxServer.prototype, "run");
  const next = await tmuxTasks(t, first);
  for (const { taskId } of tasks) assert.equal((await next.registry.get(taskId)).status, "running");
  assert.deepEqual(
    calls.mock.calls.map(({ arguments: [args] }) => args.slice(0, 2)),
    [["list-panes", "-a"]],
  );
});

test("closing the server of a Pi ends its tasks and removes its socket", async (t) => {
  const { start } = await tmuxTasks(t);
  const task = await start("sleep 30");
  const server = new TmuxServer(task.socketName);
  const runner = await server.terminal(task.sessionName).leader();
  assert.ok(existsSync(join(sockets, task.socketName)));
  await server.close();
  assert.equal(existsSync(join(sockets, task.socketName)), false);
  await until(() => !isAlive(runner), "the runner");
  await server.close();
});

test("with the last task's socket go those of exited Pi processes, never one in use or a file that is no socket", async (t) => {
  const { start, ended } = await tmuxTasks(t);
  const task = await start("true");
  const at = (suffix) => join(sockets, `pi-bg-${exitedPi(suffix)}`);
  const tmux = (path, ...args) => execFileSync("tmux", ["-f", "/dev/null", "-S", path, ...args]);
  for (const suffix of ["dead00", "abcdef"]) tmux(at(suffix), "new-session", "-d", "sleep 20");
  tmux(at("dead00"), "kill-server");
  t.after(() => tmux(at("abcdef"), "kill-server"));
  writeFileSync(at("aaaaaa"), "not a socket");
  symlinkSync(at("aaaaaa"), at("bbbbbb"));
  writeFileSync(join(sockets, "default-like"), "");
  await ended(task);
  const server = new TmuxServer(task.socketName);
  await until(async () => !(await server.terminal(task.sessionName).exists()), "the server ended with its last task");
  assert.ok(existsSync(join(sockets, task.socketName)), "tmux leaves the socket behind");
  await server.close();
  const left = [at("aaaaaa"), at("bbbbbb"), at("abcdef"), join(sockets, "default-like")];
  assert.deepEqual(
    left.filter((path) => existsSync(path)).map((path) => basename(path)),
    left.map((path) => basename(path)),
  );
  assert.deepEqual([existsSync(at("dead00")), existsSync(join(sockets, task.socketName))], [false, false]);
  assert.equal(dirname(at("dead00")), sockets);
});
