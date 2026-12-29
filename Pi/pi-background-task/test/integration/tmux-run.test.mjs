import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readJson, setEnv, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { TaskRecord } from "../../src/records/record.ts";
import { TmuxServer } from "../../src/terminal/tmux.ts";
import { plant, TASK_A } from "../support/tasks.mjs";
import { privateTmux, tmuxTasks } from "../support/tmux.mjs";

privateTmux();

test("a command's exit code is recorded and everything it printed is saved, from the first byte", async (t) => {
  const { start, ended, output, registry } = await tmuxTasks(t);
  const task = await start("printf 'first\\n'; sleep 0.1; printf 'last\\n'; exit 3", { name: "build" });
  assert.deepEqual([task.status, task.name], ["running", "build"]);
  const { status, exitCode } = await ended(task);
  assert.deepEqual([status, exitCode], ["failed", 3]);
  assert.match(await output(task, /last/), /^first\nlast\n/);
  assert.equal(await registry.ledger.isDue(task.taskId), false, "the wait told it");
});

test("a wait returns only after the last line beyond the cap has reached the log", async (t) => {
  const { start, ended, registry } = await tmuxTasks(t, { server: (name) => new TmuxServer(name, 2048) });
  const task = await start("yes message | head -c 100000; echo error-reason; exit 1");
  assert.equal((await ended(task)).exitCode, 1);
  const log = await registry.logs(task.taskId, { offset: -128 });
  assert.match(log.text, /error-reason\n$/);
});

test("what a running task prints can be read at once, from its log and from its screen", async (t) => {
  const { start, output, registry } = await tmuxTasks(t);
  const task = await start("printf 'listening on 3000\\n'; sleep 30");
  await output(task, /listening on 3000/);
  await until(async () => (await registry.screen(task.taskId)).text.includes("listening on 3000"), "the screen");
});

test("a command with a terminal does not open a pager and wait for a reader", async (t) => {
  setEnv(t, { PAGER: "false", GIT_PAGER: "false" });
  const { start, ended, output } = await tmuxTasks(t);
  const task = await start(
    'echo "$PAGER/$GIT_PAGER"; printf "result\\n" > change; git -p diff --no-index /dev/null change',
  );
  assert.equal((await ended(task)).exitCode, 1);
  assert.match(await output(task, /\//), /cat\/cat[\s\S]*\+result/);
});

test("text, keys and Enter reach a program in order, in a folder whose name tmux and a shell would misread", async (t) => {
  // tmux would end tasks nobody looks at, and keep finished ones, if it read the user's configuration.
  const home = tempDir(t);
  writeFiles(home, { ".tmux.conf": "set -g destroy-unattached on\nset -g remain-on-exit on\n" });
  setEnv(t, { HOME: home });
  const project = join(tempDir(t), "proj'a#h##x#{host}%s 100%;");
  mkdirSync(project);
  const { start, ended, output, registry } = await tmuxTasks(t, { project });
  const task = await start('pwd -P; IFS= read -r a; IFS= read -r b; printf \'[%s][%s]\\n\' "$a" "$b"');
  await output(task, /proj/);
  await registry.send(task.taskId, { text: "hello $HOME; literal\ntwo; three;", enter: true });
  assert.equal((await ended(task)).status, "completed");
  const text = await output(task, /\]\[/);
  assert.ok(text.includes("[hello $HOME; literal][two; three;]"), text);
  assert.ok(text.startsWith(realpathSync(project)), text);
});

test("a command that cannot start, or whose start signal never comes, ends with the reason", async (t) => {
  const { start, ended } = await tmuxTasks(t, { limits: { gate: 100 } });
  const gate = t.mock.method(TaskRecord.prototype, "openGate", () => undefined);
  const waiting = await ended(await start("true"));
  assert.deepEqual([waiting.status, waiting.reason], ["failed", "Timed out waiting for start signal"]);
  gate.mock.restore();
  const shellPath = join(tempDir(t), "not-executable");
  writeFileSync(shellPath, "");
  const { status, reason } = await ended(await start("true", { shellPath }));
  assert.equal(status, "failed");
  assert.match(reason, /EACCES/);
});

test("the runner still works as a Pi of an earlier release starts it: at its place, with the folder alone", (t) => {
  const project = tempDir(t);
  const command = "echo $PI_MODEL > model; exit 4";
  const pi = `run_20261222T000000000_p${process.pid}_old000`;
  const folder = join(
    plant(project, pi, TASK_A, { meta: { command, cwd: project, sessionEnv: { PI_MODEL: "m1" } } }),
    TASK_A,
  );
  writeFiles(folder, { "start.signal": "start\n" });
  const runner = fileURLToPath(new URL("../../src/runner.mjs", import.meta.url));
  // In a process group of its own, as tmux starts it: at the end it kills that group.
  spawnSync(process.execPath, [runner, folder], { detached: true });
  const { status, exitCode, taskId } = readJson(join(folder, "result.json"));
  assert.deepEqual([status, exitCode, taskId], ["failed", 4, TASK_A]);
  assert.equal(readFileSync(join(project, "model"), "utf8"), "m1\n");
});
