import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { readJson, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { FakeRex } from "../../../../scripts/pi/testkit/rex.mjs";
import { IDENTITY } from "../../src/identity.ts";
import { TmuxServer } from "../../src/terminal/tmux.ts";
import { OUTPUT_ENTRY } from "../../src/transcript/entries.ts";
import { loaded, session } from "../support/session.mjs";
import { privateTmux, tmuxTasks } from "../support/tmux.mjs";

privateTmux();

test("/bg is the only command until commands.aliases brings the short ones back", async (t) => {
  assert.deepEqual([...loaded(t).api.commands.keys()], ["bg"]);
  const app = await session(t, { config: { schema: 1, commands: { aliases: true } } });
  assert.deepEqual([...app.api.commands.keys()], ["bg", "bg-tasks", "bg-attach", "bg-clear", "bg-panes"]);
  await app.api.commands.get("bg-panes").handler("status", app.ctx);
  assert.match(app.last.message, /Automatic panes on/);
});

test("a configured shortcut survives loading and none leaves the key free", (t) => {
  const keys = (tasks) => [...loaded(t, { config: { schema: 1, keys: { tasks } } }).api.shortcuts.keys()];
  assert.deepEqual(keys("alt+f3"), ["alt+f3"]);
  assert.deepEqual(keys(""), []);
});

test("status shows the version, the branch's tasks and where each setting comes from", async (t) => {
  const app = await session(t, {
    env: { PI_REX_BG_PANES: "0" },
    config: { schema: 1, rex: { attach: "interactive" } },
  });
  await app.run("status");
  assert.equal(
    app.last.message,
    `${IDENTITY.product} ${IDENTITY.version}
0 running tasks, 0 other tasks on this branch
Model: enable codemode or tool_search to discover background tasks (pi --tools +codemode).
Rex panes: Automatic panes off, interactive; not running inside Rex.
Settings:
  rex.panes = off (environment)
  rex.attach = interactive (file)
  keys.tasks = ${process.platform === "darwin" ? "ctrl+shift+t" : "ctrl+alt+b"} (default)
  commands.aliases = off (default)
  update.check = off (default)`,
  );
});

test("status reports the active discovery tool without enabling one", async (t) => {
  const tools = ["read", "bash"];
  const app = await session(t, { getActiveTools: () => tools });
  for (const name of ["codemode", "tool_search"]) {
    tools.push(name);
    await app.run("status");
    assert.ok(app.last.message.includes(`Model: background tasks via ${name}.`));
    tools.pop();
  }
  tools.push("task_start");
  await app.run("status");
  assert.match(app.last.message, /Model: task_start is active directly/);
});

test("the pane switches are the settings, and opening a pane outside Rex says why it cannot", async (t) => {
  const app = await session(t);
  for (const [action, stored] of [
    ["off", { schema: 1, rex: { panes: false } }],
    ["rw", { schema: 1, rex: { panes: false, attach: "interactive" } }],
    ["ro", { schema: 1, rex: { panes: false } }],
    ["on", { schema: 1 }],
  ]) {
    await app.run(`panes ${action}`);
    assert.deepEqual(readJson(app.configFile), stored, action);
  }
  for (const action of ["open", "close"]) {
    await app.run(`panes ${action}`);
    assert.deepEqual(app.last, { message: "Pi is not running in a Rex terminal.", level: "warning" });
  }
  await app.run("panes sideways");
  assert.match(app.last.message, /^Usage: \/bg panes \[open\|close\|on\|off\|ro\|rw\|status\]$/);
});

test("completion offers pane actions, settings and their values", async (t) => {
  const app = await session(t);
  assert.deepEqual(await app.complete("panes o"), ["panes open", "panes on", "panes off"]);
  assert.deepEqual(await app.complete("set rex.attach i"), ["set rex.attach interactive"]);
  assert.equal(await app.complete("attach "), undefined, "no task runs");
});

test("where nobody can be notified, a command writes into the transcript", async (t) => {
  const app = await session(t, { context: { mode: "print", hasUI: false } });
  for (const line of ["tasks all", "status", "attach"]) await app.run(line);
  assert.deepEqual(app.record.notices, []);
  assert.deepEqual(
    app.api.entries.map(({ customType, data }) => [customType, data.title, data.body.split("\n")[0]]),
    [
      [OUTPUT_ENTRY, "Background Tasks", "No background tasks."],
      [OUTPUT_ENTRY, `${IDENTITY.product} ${IDENTITY.version}`, "0 running tasks, 0 other tasks on this branch"],
      [OUTPUT_ENTRY, "Usage: /bg attach <taskId>", ""],
    ],
  );
});

test("uninstall takes the settings and the tasks' controls, and nothing brings them back", async (t) => {
  const app = await session(t);
  await app.run("set rex.panes off");
  await app.run("uninstall");
  assert.match(app.last.message, /data was removed/);
  for (const line of ["status", "set rex.panes on"]) await app.run(line);
  assert.deepEqual(
    app.record.notices.slice(-2).map(({ level }) => level),
    ["error", "error"],
  );
  assert.equal(existsSync(app.configFile), false);
});

test("an uninstall closes the panes it opened, also those of another Pi's tasks, which run on", async (t) => {
  const rex = new FakeRex();
  const context = { isProjectTrusted: () => true };
  const app = await session(t, { context, env: { REX_BLOCK: FakeRex.PI }, exec: rex.exec() });
  const other = await tmuxTasks(t, {
    project: app.project,
    instanceId: `run_20260101T000000000_p${process.ppid}_other0`,
  });
  const task = await other.start("sleep 30", { name: "theirs" });
  await app.run("panes");
  assert.deepEqual([app.last.message, rex.picture], ["Opened 1 task pane for 1 running task.", "pi | bg: theirs"]);
  await app.run("uninstall");
  assert.equal(rex.picture, "pi");
  assert.equal((await other.registry.get(task.taskId)).status, "running");
});

test("an uninstall that cannot stop a task keeps the package, its settings and the controls", async (t) => {
  const app = await session(t, { config: { schema: 1, rex: { panes: false } } });
  const source = `npm:${IDENTITY.packageName}`;
  writeFiles(app.agentDir, { "settings.json": { packages: [source] } });
  const { details } = await app.call("task_start", { command: "sleep 60" });
  const run = t.mock.method(TmuxServer.prototype, "run", async ([command]) => {
    if (command === "has-session") return "";
    throw new Error("tmux busy");
  });
  t.mock.method(process, "kill", (_pid, signal) => {
    if (signal) throw new Error("not in this test");
    return true;
  });
  await app.run("uninstall");
  t.mock.restoreAll();
  assert.ok(run.mock.callCount() > 0);
  assert.match(app.last.message, /still installed.*tmux busy/s);
  assert.deepEqual(readJson(join(app.agentDir, "settings.json")).packages, [source]);
  assert.ok(existsSync(app.configFile));
  const { structuredContent } = await app.call("task_status", { taskIds: [details.taskId] });
  assert.equal(structuredContent.tasks[0].status, "running");
  await app.run("uninstall");
  assert.match(app.last.message, /was removed/);
});

test("a failed private server shutdown cannot remove the package or its controls", async (t) => {
  const app = await session(t, { config: { schema: 1, rex: { panes: false } } });
  const { details } = await app.call("task_start", { command: "true" });
  await app.call("task_wait", { taskIds: [details.taskId] });
  const close = t.mock.method(TmuxServer.prototype, "close", async () => {
    throw Error("server did not stop");
  });
  await app.run("uninstall");
  close.mock.restore();
  assert.match(app.last.message, /server did not stop/);
  assert.equal(existsSync(app.configFile), true);
  await app.run("status");
  assert.match(app.last.message, /Pi Background Task/);
});

test("mistyped pane and clear arguments change nothing", async (t) => {
  const app = await session(t);
  for (const line of ["panes constructor", "panes off typo", "tasks unknown", "clear all"]) {
    await app.run(line);
    assert.equal(app.last.level, "warning", line);
    assert.match(app.last.message, /Usage:/);
  }
  assert.equal(existsSync(app.configFile), false);
});
