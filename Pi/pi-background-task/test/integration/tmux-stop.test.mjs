import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { TaskRegistry } from "../../src/tasks/registry.ts";
import { TmuxServer } from "../../src/terminal/tmux.ts";
import { exitedPi } from "../support/tasks.mjs";
import { gone, privateTmux, tmuxTasks } from "../support/tmux.mjs";

privateTmux();

/** The pid a command wrote into a file of its folder. */
async function pidIn(file) {
  await until(() => existsSync(file) && readFileSync(file, "utf8").trim(), `a pid in ${file}`);
  return Number(readFileSync(file, "utf8"));
}

/** Prints the pid of a background child that ignores what `ignores` names. */
const child = (ignores) => `(trap '' ${ignores}; sleep 60) >/dev/null 2>&1 & echo $! > child.pid`;

test("a stop right after the start is a stop like any other, and does not wait for a runner that is gone", async (t) => {
  const { start, registry, project, instanceId } = await tmuxTasks(t);
  // Pi may have gone on to another project: then a second registry stops what the first one started.
  const elsewhere = new TaskRegistry({ project, instanceId });
  t.after(() => elsewhere.dispose());
  for (const stopper of [registry, elsewhere]) {
    const task = await start("sleep 30");
    const began = Date.now();
    assert.equal((await stopper.stop(task.taskId)).status, "cancelled");
    assert.ok(Date.now() - began < 700, `it took ${Date.now() - began} ms`);
  }
});

test("forcing several tasks to stop together returns an outcome for every task", async (t) => {
  const { start, registry } = await tmuxTasks(t);
  const tasks = await Promise.all(Array.from({ length: 6 }, () => start("sleep 30")));
  const ended = await Promise.all(tasks.map(({ taskId }) => registry.stop(taskId, { force: true })));
  assert.deepEqual(
    ended.map(({ status }) => status),
    tasks.map(() => "cancelled"),
  );
  assert.equal(registry.active, false);
});

test("Ctrl+C ends a command and takes its background jobs along", async (t) => {
  const { start, registry, project } = await tmuxTasks(t);
  // Shell built-ins such as wait can translate Ctrl+C to an exit code. Exercise the signal itself.
  const task = await start(`${child("INT")}; exec sleep 60`);
  const pid = await pidIn(join(project, "child.pid"));
  const { status, signal } = await registry.stop(task.taskId);
  assert.deepEqual([status, signal], ["cancelled", "SIGINT"]);
  await gone(pid);
});

test("a forced stop does not wait, and ends what ignores every polite signal", async (t) => {
  const { start, registry, project } = await tmuxTasks(t);
  const task = await start(`trap '' HUP INT TERM; ${child("HUP INT TERM")}; wait; sleep 60`);
  const pid = await pidIn(join(project, "child.pid"));
  const began = Date.now();
  const { status, signal } = await registry.stop(task.taskId, { force: true });
  assert.ok(Date.now() - began < 1_000, `it took ${Date.now() - began} ms`);
  assert.equal(status, "cancelled");
  assert.ok(["SIGTERM", "SIGKILL"].includes(signal), signal);
  await gone(pid);
});

test("a stop that Ctrl+C does not achieve goes on to force", async (t) => {
  const { start, registry, output } = await tmuxTasks(t);
  const task = await start("trap '' INT; echo deaf; while :; do sleep 0.1; done");
  await output(task, /deaf/);
  const { status, signal } = await registry.stop(task.taskId);
  assert.deepEqual([status, signal], ["cancelled", "SIGTERM"]);
});

test("what a command started ends with it, also when its runner is killed, before a stop or during one", async (t) => {
  const { start, registry, ended, project } = await tmuxTasks(t);
  const orphaned = async () => {
    const task = await start(`${child("HUP INT TERM")}; wait`);
    const pid = await pidIn(join(project, "child.pid"));
    rmSync(join(project, "child.pid"));
    const runner = await new TmuxServer(task.socketName).terminal(task.sessionName).leader();
    return { task, pid, kill: () => process.kill(runner, "SIGKILL") };
  };
  const unseen = await orphaned();
  unseen.kill();
  assert.equal((await ended(unseen.task)).status, "interrupted");
  await gone(unseen.pid);
  const stopped = await orphaned();
  const stopping = registry.stop(stopped.task.taskId);
  stopped.kill();
  assert.ok(["cancelled", "interrupted"].includes((await stopping).status), "whichever came first");
  await gone(stopped.pid);
});

test("a command that ends by itself leaves no background job behind", async (t) => {
  const { start, ended, project } = await tmuxTasks(t);
  const task = await start(`${child("HUP INT TERM")}; sleep 0.1`);
  assert.equal((await ended(task)).status, "completed");
  await gone(await pidIn(join(project, "child.pid")));
});

test("a task's time runs out, whether its session is there or Pi went on to another project", async (t) => {
  const { start, ended, registry, project, instanceId } = await tmuxTasks(t);
  assert.equal((await ended(await start("sleep 30", { timeoutSeconds: 1 }))).status, "timed_out");
  const task = await start("sleep 30", { timeoutSeconds: 1 });
  registry.dispose();
  const later = await tmuxTasks(t, { project, instanceId });
  later.registry.dispose();
  await until(async () => (await later.registry.get(task.taskId)).status === "timed_out", "the runner's own timeout");
});

test("the tasks of a Pi that was killed end by themselves, with what they started, and read as interrupted", async (t) => {
  const { start, registry, project } = await tmuxTasks(t, { instanceId: exitedPi("dead00") });
  const task = await start(`nohup sleep 45 >/dev/null 2>&1 & echo $! > child.pid; wait`);
  const pid = await pidIn(join(project, "child.pid"));
  await until(async () => (await registry.get(task.taskId)).status === "interrupted", "the runner noticed");
  assert.equal((await registry.get(task.taskId)).reason, "the Pi that started it exited");
  await gone(pid);
});

test("closing the terminal ends the runner and a deaf command, also when the task's folder is gone", async (t) => {
  const { start, registry, project } = await tmuxTasks(t);
  const marker = join(tempDir(t), "command.pid");
  const task = await start(`trap '' HUP TERM; echo $$ > '${marker}'; while :; do sleep 0.1; done`);
  const command = await pidIn(marker);
  rmSync(join(project, ".pi"), { recursive: true });
  const server = new TmuxServer(task.socketName);
  const runner = await server.terminal(task.sessionName).leader();
  await server.close();
  await gone(runner, "the runner");
  await gone(command, "the command");
  assert.equal(registry.active, true, "the registry only notices at its next look");
});
