import assert from "node:assert/strict";
import { chmodSync, existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { recordingContext } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { readJson, setEnv, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { FakeRex } from "../../../../scripts/pi/testkit/rex.mjs";
import { Terminal } from "../../../../scripts/pi/testkit/terminal.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { IDENTITY } from "../../src/identity.ts";
import { instanceId, startedProjects } from "../../src/session/process.ts";
import { announcedTasks, startedTasks } from "../../src/transcript/branch.ts";
import { STATUS_KEY } from "../../src/transcript/entries.ts";
import { session } from "../support/session.mjs";
import { exitedPi, plant, TASK_A, TASK_B } from "../support/tasks.mjs";
import { privateTmux } from "../support/tmux.mjs";

privateTmux();

test("a session records the running version, and its end clears the RPC status line", async (t) => {
  const app = await session(t, { context: { mode: "rpc" } });
  assert.equal(readJson(join(app.agentDir, "pi-background-task", "state.json")).version, IDENTITY.version);
  await app.api.emit("session_shutdown", { reason: "new" }, app.ctx);
  assert.deepEqual(app.record.statuses.at(-1), { key: STATUS_KEY, value: undefined });
});

test("a settings file that cannot be used is reported when the session starts", async (t) => {
  const app = await session(t, { config: "{ not json" });
  assert.match(app.record.notices[0].message, /config\.json is not used because it is not valid JSON/);
  assert.equal(app.record.notices[0].level, "warning");
});

test("a project that others may change says so in every tool, and works as soon as that is fixed", async (t) => {
  const app = await session(t);
  plant(app.project, exitedPi("old000"), TASK_A, { result: {} });
  chmodSync(app.project, 0o777);
  await assert.rejects(app.api.emit("session_start", { reason: "startup" }, app.ctx), /can be changed by other users/);
  for (const use of [() => app.call("task_status", {}), () => app.call("task_start", { command: "true" })])
    await assert.rejects(use, /can be changed by other users.*chmod go-w/);
  await app.run("status");
  assert.match(app.last.message, /can be changed by other users/);
  chmodSync(app.project, 0o755);
  assert.deepEqual((await app.call("task_status", {})).details.tasks, []);
});

test("a Pi that loaded another release before goes on with the id and the projects that one left", (t) => {
  const [id, legacy, projects] = ["instance-id", "", "started-projects"].map((name) =>
    Symbol.for(name ? `orbit.pi-background-task.${name}` : "pi-background-task.instance-id"),
  );
  const before = [id, legacy, projects].map((key) => [key, globalThis[key]]);
  t.after(() =>
    before.forEach(([key, value]) => (value === undefined ? delete globalThis[key] : (globalThis[key] = value))),
  );
  globalThis[projects] = new Set(["/work"]);
  delete globalThis[id];
  globalThis[legacy] = "run_20260908T120000000_p42_liming";
  assert.equal(instanceId(), "run_20260908T120000000_p42_liming", "the package this one replaces");
  globalThis[id] = "run_20261222T120000000_p42_orbit0";
  assert.equal(instanceId(), "run_20261222T120000000_p42_orbit0");
  assert.deepEqual([...startedProjects()], ["/work"]);
});

test("tasks run on through /resume into another project, and quitting there stops them all the same", async (t) => {
  const app = await session(t);
  const { details: task } = await app.call("task_start", { command: "sleep 60" });
  const end = () => {
    const file = join(dirname(task.logPath), "result.json");
    return existsSync(file) ? readJson(file) : undefined;
  };
  await app.api.emit("session_shutdown", { reason: "resume" }, app.ctx);
  const elsewhere = recordingContext(tempDir(t)).ctx;
  await app.api.emit("session_start", { reason: "resume" }, elsewhere);
  assert.equal(end(), undefined);
  await app.api.emit("session_shutdown", { reason: "quit" }, elsewhere);
  assert.deepEqual([end().status, end().reason], ["cancelled", "quit"]);
});

test("Rex gets the running task back once and removes the empty shell of one that ended", async (t) => {
  const rex = new FakeRex();
  const app = await session(t, { context: { mode: "tui" }, env: { REX_BLOCK: rex.self }, exec: rex.exec() });
  const run = async (name) => (await app.call("task_start", { name, command: "sleep 60" })).details;
  await run("keep");
  const ended = await run("done");
  await until(() => rex.panes.length === 2, "both task panes");
  await app.call("task_kill", { taskId: ended.taskId });
  await app.api.emit("session_shutdown", { reason: "reload" }, app.ctx);
  const old = rex.panes;
  delete globalThis[Symbol.for("orbit.pi-background-task.rex-panes")];
  delete globalThis[Symbol.for("orbit.rex.side-strip.v1")];
  rex.restart(
    Object.fromEntries(
      old.map((block) => {
        const terminal = Terminal.start(t, { command: ["/bin/sh"], cwd: app.project, env: process.env });
        const pid = Number(terminal.tmux("display-message", "-p", "#{pane_pid}"));
        return [block, { foreground: { name: "sh", pid }, ancestors: [] }];
      }),
    ),
  );
  await app.api.emit("session_start", { reason: "startup" }, app.ctx);
  await until(() => rex.picture === "pi | bg: keep", "a live monitor and no unused shell");
  assert.ok(!old.includes(rex.panes[0]));
  assert.ok(rex.state.programs[rex.panes[0]].command.includes("attach-session"));
  await app.run("panes open");
  assert.equal(rex.panes.length, 1);
  await app.run("panes close");
  assert.equal(rex.picture, "pi");
});

test("a task pane that goes along into another session leaves no empty shell after a restart of Rex", async (t) => {
  const rex = new FakeRex();
  const app = await session(t, { context: { mode: "tui" }, env: { REX_BLOCK: rex.self }, exec: rex.exec() });
  await app.call("task_start", { name: "build", command: "sleep 60" });
  await until(() => rex.panes.length === 1, "the task pane");
  const marks = join(app.agentDir, "pi-background-task", "rex");
  for (const reason of ["new", "resume", "fork"]) {
    await app.api.emit("session_shutdown", { reason }, app.ctx);
    app.ctx.sessionManager.getSessionId = () => reason;
    await app.api.emit("session_start", { reason }, app.ctx);
    assert.equal(rex.picture, "pi | bg: build", "the task and its pane go on");
    assert.equal(readdirSync(marks).length, 1, "only the session on the screen brings it back");
  }
  await app.api.emit("session_shutdown", { reason: "reload" }, app.ctx);
  delete globalThis[Symbol.for("orbit.pi-background-task.rex-panes")];
  delete globalThis[Symbol.for("orbit.rex.side-strip.v1")];
  const terminal = Terminal.start(t, { command: ["/bin/sh"], cwd: app.project, env: process.env });
  const pid = Number(terminal.tmux("display-message", "-p", "#{pane_pid}"));
  rex.restart({ [rex.panes[0]]: { foreground: { name: "sh", pid }, ancestors: [] } });
  await app.api.emit("session_start", { reason: "startup" }, app.ctx);
  await until(() => rex.picture === "pi", "no empty shell");
  assert.deepEqual(readdirSync(marks), []);
});

test("quitting a Pi that started no task starts no process", async (t) => {
  const bin = tempDir(t);
  writeFiles(bin, { tmux: `#!/bin/sh\ntouch '${bin}/called'\n` });
  setEnv(t, { PATH: `${bin}:${process.env.PATH}` });
  const app = await session(t);
  await app.api.emit("session_shutdown", { reason: "quit" }, app.ctx);
  assert.equal(existsSync(join(bin, "called")), false);
});

test("the branch shows the tasks its entries name: a direct task_start's result, and the entry of one from codemode", () => {
  const result = (toolName, details) => ({ type: "message", message: { role: "toolResult", toolName, details } });
  const entry = (customType, taskId) => ({ type: "custom", customType, data: { taskId } });
  const told = (customType, tasks) => ({ type: "custom_message", customType, details: { tasks } });
  const branch = [
    result("task_start", { taskId: TASK_A }),
    result("task_wait", { completed: [{ taskId: "bg_waited" }] }),
    result("task_start", { taskId: 42 }),
    { type: "custom" },
    entry("pi-background-task:started", TASK_B),
    entry("other", "bg_foreign"),
    told("pi-background-task:completion", [{ taskId: TASK_B }, "damaged"]),
    told("other", [{ taskId: TASK_A }]),
    told("pi-background-task:completion", undefined),
  ];
  assert.deepEqual([...startedTasks({ getBranch: () => branch })], [TASK_A, TASK_B]);
  assert.deepEqual([...announcedTasks({ getBranch: () => branch })], [TASK_B]);
});
