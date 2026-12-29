import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { endMark, isAlive } from "../../src/protocol.mjs";
import { exitedPi, fakeTasks, metaOf, plant, TASK_A } from "../support/tasks.mjs";

const ended = (registry) => {
  const tasks = [];
  registry.on("ended", ({ taskId }) => tasks.push(taskId));
  return tasks;
};

test("a pane can reattach to a surviving terminal only for this session and after its old Pi exited", async (t) => {
  const { registry, project, server } = fakeTasks(t, { sessionId: "same" });
  const old = exitedPi("before");
  plant(project, old, TASK_A, { meta: { piSessionId: "same" } });
  server.sessions.add(metaOf(TASK_A, old).sessionName);
  const task = await registry.forPane(TASK_A);
  assert.equal(task.taskId, TASK_A);
  assert.equal(server.calls.start, 0, "the command is never run again");
  const other = fakeTasks(t, { project, server, sessionId: "different" });
  assert.equal(await other.registry.forPane(TASK_A), undefined);
  const live = fakeTasks(t, { project, server, sessionId: "same" });
  const started = await live.start();
  assert.equal(await registry.forPane(started.taskId), undefined);
  await live.end(started);
});

test("a start tells the running task, with a name that fits one line", async (t) => {
  const { registry, start } = fakeTasks(t);
  const started = [];
  registry.on("started", (task) => started.push(task));
  const task = await start({ command: "printf '\\033[2J'\necho \u001b]0;title\u0007 done" });
  assert.equal(task.name, "printf '\\033[2J' echo done");
  assert.deepEqual([started, task.status], [[task], "running"]);
  assert.ok(task.attachCommand);
  assert.equal((await start({ name: " unit\n  tests " })).name, "unit tests");
  const long = await start({ command: `${"x".repeat(79)}🧑‍💻 -server` });
  assert.ok(long.name.isWellFormed());
  assert.ok(long.name.endsWith("-server"));
  await assert.rejects(start({ command: "  " }), /must not be empty/);
});

test("without tmux a start says what is missing and leaves nothing behind; later ones work", async (t) => {
  const { registry, server, start, project } = fakeTasks(t);
  server.available = false;
  await assert.rejects(start(), /tmux is required/);
  assert.equal(existsSync(join(project, ".pi")), false);
  server.available = true;
  await Promise.all([start(), start(), start()]);
  assert.equal(registry.liveCount(), 3);
});

test("a start that fails half way is recorded with the reason", async (t) => {
  const { registry, server, start } = fakeTasks(t);
  server.start = async () => {
    throw new Error("tmux new-session failed: no space");
  };
  await assert.rejects(start(), /no space/);
  const [task] = await registry.list("all");
  assert.deepEqual([task.status, task.reason, registry.active], ["failed", "tmux new-session failed: no space", false]);
});

test("an end is told once, and the registry looks after tasks only while some run", async (t) => {
  const { registry, server, start, end } = fakeTasks(t);
  assert.equal(registry.active, false);
  const told = ended(registry);
  const [first, second] = [await start(), await start()];
  await end(first);
  await until(() => told.length === 1, "the first end");
  assert.equal(registry.active, true);
  await end(second, { status: "failed", exitCode: 3 });
  await until(() => !registry.active, "nothing left to look after");
  const asked = server.calls.leader;
  await delay(80);
  assert.deepEqual([told, server.calls.leader], [[first.taskId, second.taskId], asked]);
  const { status, exitCode, attachCommand } = await registry.get(second.taskId);
  assert.deepEqual([status, exitCode, attachCommand], ["failed", 3, undefined]);
});

test("an end is told once the last output is in the log, also when a signal ended the command", async (t) => {
  const { registry, start, store } = fakeTasks(t);
  const told = ended(registry);
  const { taskId, startedAt, logPath } = await start();
  rmSync(endMark(logPath));
  store.own(taskId).finish({ status: "failed", exitCode: null, signal: "SIGSEGV", startedAt });
  await delay(80);
  assert.deepEqual(told, []);
  writeFileSync(endMark(logPath), "");
  await until(() => told.length, "the end");
});

test("a reloaded registry takes over the running tasks of its Pi process", async (t) => {
  const first = fakeTasks(t);
  const task = await first.start({ timeoutSeconds: 600 });
  first.registry.dispose();
  await assert.rejects(first.start(), /has ended/);
  const second = fakeTasks(t, first);
  await second.registry.open();
  assert.equal(second.registry.active, true);
  assert.equal((await second.registry.get(task.taskId)).status, "running");
  const told = ended(second.registry);
  await second.end(task);
  await until(() => told.includes(task.taskId), "the end of the earlier load's task");
});

test("a session that ends while a task starts does not go on watching it", async (t) => {
  const { registry, server, start } = fakeTasks(t);
  const slow = Promise.withResolvers();
  const run = server.start.bind(server);
  server.start = async (program) => {
    await slow.promise;
    return run(program);
  };
  const starting = start({ timeoutSeconds: 600 });
  await delay(10);
  registry.dispose();
  slow.resolve();
  assert.equal((await starting).status, "running", "the task itself runs, and the next session takes it over");
  assert.equal(registry.active, false);
});

test("a running task costs no tmux process: its runner's pid answers, and tmux only once that is gone", async (t) => {
  const runner = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  t.after(() => runner.kill("SIGKILL"));
  const { registry, server, start } = fakeTasks(t, { everyMs: 5 });
  server.runner = runner.pid;
  const task = await start();
  await delay(60);
  assert.deepEqual(
    [(await registry.get(task.taskId)).status, server.calls.exists, server.calls.leader],
    ["running", 0, 0],
  );
  server.sessions.clear();
  runner.kill("SIGKILL");
  await until(() => !registry.active, "the killed runner is noticed");
  assert.deepEqual([(await registry.get(task.taskId)).status, registry.liveCount()], ["interrupted", 0]);
});

test("what outlives a killed runner ends too, also when tmux was last asked about it a minute ago", async (t) => {
  // It leads a process group, as tmux starts it, with a command in it that ignores polite signals.
  const deaf = "trap '' TERM; sleep 60 & echo $!; wait";
  const runner = spawn("/bin/sh", ["-c", deaf], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
  const command = Number((await once(runner.stdout, "data"))[0]);
  t.after(() => isAlive(command) && process.kill(command, "SIGKILL"));
  const { registry, server, start } = fakeTasks(t);
  server.runner = runner.pid;
  const task = await start();
  const { now } = Date;
  t.mock.method(Date, "now", () => now() + 60_500);
  server.sessions.clear();
  runner.kill("SIGKILL");
  await until(() => !registry.active && !isAlive(command), "both are gone");
  assert.equal((await registry.get(task.taskId)).status, "interrupted");
});

test("looks at the tasks never overlap when tmux answers slowly", async (t) => {
  const { server, start } = fakeTasks(t, { everyMs: 5 });
  let [now, most] = [0, 0];
  server.terminals.leader = async () => {
    most = Math.max(most, ++now);
    await delay(30);
    now -= 1;
    return 99_999_991;
  };
  await start();
  most = 0;
  await delay(150);
  assert.equal(most, 1);
});

test("a tmux that does not answer says nothing about a task: it runs on", async (t) => {
  const { registry, server, start, store } = fakeTasks(t);
  const task = await start();
  server.terminals.leader = async () => {
    throw new Error("tmux list-panes failed: spawn tmux EAGAIN");
  };
  assert.equal((await registry.get(task.taskId)).status, "running");
  assert.equal(store.own(task.taskId).ended, false);
});

test("a task that still starts is not taken for one whose terminal is gone, until it took too long", async (t) => {
  const { registry, store, instanceId } = fakeTasks(t);
  const createdAt = (msAgo) => new Date(Date.now() - msAgo).toISOString();
  const record = await store.create(metaOf(TASK_A, instanceId, { status: "starting", createdAt: createdAt(0) }));
  assert.equal((await registry.get(TASK_A)).status, "starting");
  await record.update((meta) => ({ ...meta, createdAt: createdAt(20_000) }));
  const { status, reason } = await registry.get(TASK_A);
  assert.deepEqual([status, reason], ["interrupted", "tmux session disappeared without a result"]);
});

test("a terminal that goes after a stop was asked for reads as that stop, not as interrupted", async (t) => {
  const { registry, server, start, store } = fakeTasks(t);
  const task = await start();
  await store.own(task.taskId).requestStop("timed_out");
  server.sessions.clear();
  const { status, reason } = await registry.get(task.taskId);
  assert.deepEqual([status, reason], ["timed_out", "timed_out"]);
});

test("a stop that fails leaves the task running and says so", async (t) => {
  const { registry, server, start, store } = fakeTasks(t);
  const task = await start();
  server.terminals.close = async () => {
    throw new Error("tmux busy");
  };
  await assert.rejects(registry.stop(task.taskId, { force: true }), /tmux busy/);
  assert.deepEqual([(await registry.get(task.taskId)).status, store.own(task.taskId).ended], ["running", false]);
});

test("stopping everything passes over tasks that ended, also one whose record is damaged", async (t) => {
  // No look at the tasks in between: it would find this one's process gone before anybody asked it to stop.
  const { registry, server, start, end, store } = fakeTasks(t, { everyMs: 60_000 });
  const [ended, running] = [await start(), await start()];
  await end(ended);
  writeFileSync(join(store.own(ended.taskId).folder, "meta.json"), "{ truncated");
  // Without a process there is nothing that Ctrl+C could reach.
  server.terminals.leader = async () => undefined;
  await registry.stopAll();
  assert.equal((await registry.get(running.taskId)).status, "cancelled");
});

test("keys reach the terminal by tmux's names in one go, and a terminal that is gone means the task ended", async (t) => {
  const { registry, server, start } = fakeTasks(t);
  const task = await start();
  await assert.rejects(registry.send(task.taskId, {}), /Provide text, enter, or key/);
  await registry.send(task.taskId, { text: "hello $HOME", key: "Ctrl+C", enter: true });
  assert.deepEqual(server.calls.sent, [{ session: task.sessionName, text: "hello $HOME", keys: ["C-c", "Enter"] }]);
  server.terminals.send = async () => {
    throw new Error("tmux load-buffer failed: can't find pane: pi-x");
  };
  await assert.rejects(registry.send(task.taskId, { text: "late" }), /^Error: Task is not running: bg_/);
  assert.equal((await registry.screen(task.taskId)).text, "screen");
  assert.match((await registry.screen(task.taskId, { plain: false })).text, /\[1mscreen/);
});

test("a task of another Pi that runs can be read but not touched; one whose Pi is gone belongs to no one", async (t) => {
  const { registry, project, server } = fakeTasks(t);
  const theirs = metaOf(TASK_A, `run_20260101T000000000_p${process.ppid}_live00`);
  plant(project, theirs.ownerInstanceId, TASK_A, { log: "their output" });
  server.sessions.add(theirs.sessionName);
  const seen = await registry.get(TASK_A);
  assert.deepEqual([seen.status, seen.ownedByCurrentInstance, seen.attachCommand], ["unknown", false, undefined]);
  assert.equal((await registry.logs(TASK_A)).text, "their output");
  for (const act of [
    () => registry.send(TASK_A, { text: "x" }),
    () => registry.stop(TASK_A),
    () => registry.screen(TASK_A),
    () => registry.wait([TASK_A]),
  ])
    await assert.rejects(act, /owned by another Pi instance/);
  assert.equal(server.calls.close, 0);

  const left = metaOf(TASK_A.replace("a", "f"), exitedPi("gone00"));
  plant(project, left.ownerInstanceId, left.taskId);
  server.sessions.add(left.sessionName);
  assert.equal((await registry.get(left.taskId)).status, "unknown");
  assert.equal((await registry.stop(left.taskId, { force: true })).status, "cancelled");
  assert.equal(server.sessions.has(left.sessionName), false);
});

test("a record of a Pi on another host says nothing about its process here", async (t) => {
  const { registry, project } = fakeTasks(t);
  plant(project, exitedPi("vm0000"), TASK_A, { meta: { ownerHost: "a-container" } });
  assert.equal((await registry.get(TASK_A)).status, "unknown");
  await assert.rejects(registry.stop(TASK_A), /owned by another Pi instance/);
});

test("one unreadable record neither keeps the tasks of a Pi from opening nor holds up the others", async (t) => {
  const first = fakeTasks(t);
  const [broken, healthy, stopped] = [await first.start(), await first.start(), await first.start()];
  first.registry.dispose();
  await first.end(stopped);
  writeFileSync(join(first.store.own(stopped.taskId).folder, "cancel.json"), "{ truncated");
  for (const file of ["meta.json", "result.json"])
    writeFileSync(join(first.store.own(broken.taskId).folder, file), "{ truncated");
  const second = fakeTasks(t, first);
  await second.registry.open();
  assert.deepEqual(await second.registry.unannounced(), []);
  const told = ended(second.registry);
  writeFileSync(join(second.store.own(healthy.taskId).folder, "unrelated"), "");
  await second.end(healthy);
  await until(() => told.includes(healthy.taskId), "the healthy task's end");
});

test("a damaged result or record, or a folder that went with its project, ends the watch and updates the count", async (t) => {
  const { registry, start, end, store } = fakeTasks(t);
  const [torn, nameless, lost] = [await start(), await start(), await start()];
  const damage = ({ taskId }, file) => writeFileSync(join(store.own(taskId).folder, file), "{ truncated");
  const counts = [];
  const removed = [];
  registry.on("removed", (ids) => removed.push(...ids));
  registry.on("changed", () => counts.push(registry.liveCount()));
  damage(torn, "result.json");
  await until(() => registry.liveCount() === 2, "the damaged result");
  damage(nameless, "meta.json");
  await end(nameless);
  await until(() => registry.liveCount() === 1, "the end of the damaged record");
  rmSync(store.own(lost.taskId).folder, { recursive: true });
  await until(() => !registry.active, "the lost folder");
  assert.deepEqual(counts, [2, 1, 0]);
  assert.deepEqual(removed, [torn.taskId, nameless.taskId, lost.taskId], "no unopenable task stays in the row");
  await assert.rejects(registry.get(lost.taskId), /Task not found/);
});

test("shutdown waits for a task already entering its terminal, then stops it", async (t) => {
  const { registry, server, start } = fakeTasks(t);
  const entering = Promise.withResolvers(),
    gate = Promise.withResolvers();
  const spawn = server.start.bind(server);
  server.start = async (program) => {
    entering.resolve();
    await gate.promise;
    return spawn(program);
  };
  const task = start();
  await entering.promise;
  const closing = registry.stopAll();
  await assert.rejects(start(), /stopping/);
  gate.resolve();
  const { taskId } = await task;
  await closing;
  assert.equal(server.sessions.size, 0);
  assert.equal((await registry.get(taskId)).status, "cancelled");
});
