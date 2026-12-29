import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { textOf } from "../../../../scripts/pi/testkit/model.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { isAlive } from "../../src/protocol.mjs";
import { answered, e2e, piWithTasks } from "../support/pi.mjs";

const START = 'return await tools.task_start({ command: "echo $$ > pid; echo up; sleep 60", name: "server" })';

test("a server lives through /reload and /new, belongs to its session, and ends with Pi", e2e, async (t) => {
  const { pi, tasks, servers } = await piWithTasks(t, { scripts: { serve: START } });
  const ui = pi.terminal(t);
  await ui.see("fixture");
  ui.send("serve");
  await answered(ui);
  await ui.see("● server", "the running server");
  ui.send("/reload");
  await ui.see(/Reloaded/i);
  await ui.see("● server", "the server after the reload");
  ui.send("/new");
  await ui.see(
    (view) => view.includes("● server") && !view.includes("The script said"),
    "a new session with the same running server",
  );
  ui.send("/bg status");
  await ui.see(/0 running tasks, 0 other tasks on this branch/);
  ui.send("/bg tasks all");
  await ui.see(/all project history[^]*● +server/, "the server in the project's history");
  ui.key("Escape");
  await ui.see((view) => !view.includes("Background Tasks"), "the panel closed");
  ui.send("/resume");
  await ui.see("serve", "the earlier session");
  ui.key("Enter");
  await ui.see((v) => v.includes("Resumed session") && v.includes("● server"), "a live task on resume");
  assert.equal(ui.rows.filter((line) => line.includes("● server")).length, 1);
  const [{ owner, result }] = tasks();
  assert.deepEqual([isAlive(owner), result], [true, undefined]);
  await ui.exit();
  const [task] = tasks();
  assert.deepEqual([task.result?.status, task.result?.reason, servers()], ["cancelled", "quit", []]);
});

test("a Pi that was killed takes its tasks along, and the resumed session shows how they ended", e2e, async (t) => {
  const { pi, tasks } = await piWithTasks(t, { scripts: { serve: START } });
  const first = pi.terminal(t, { session: "one" });
  await first.see("fixture");
  first.send("serve");
  await answered(first);
  process.kill(tasks()[0].owner, "SIGKILL");
  await until(() => tasks()[0].result, "the runner notices", { timeoutMs: 15_000, everyMs: 100 });
  assert.equal(tasks()[0].result.status, "interrupted");
  // Only a trusted project exposes records of another Pi, even on the same branch.
  const isolated = pi.terminal(t, { session: "one", args: ["--no-approve"] });
  await isolated.see("The script said");
  isolated.send("/bg");
  await isolated.see("No background tasks yet.");
  isolated.key("Escape");
  await isolated.see((view) => !view.includes("Background Tasks"), "the panel closed");
  await isolated.exit();
  const requests = pi.model.requests.length;
  const second = pi.terminal(t, { session: "one", args: ["--approve"] });
  await second.see("The script said");
  second.send("/bg");
  await second.see(/1 task {2}current session branch[^]*× +server/, "the task of the killed Pi");
  second.key("Escape");
  await second.see((view) => !view.includes("Background Tasks"), "the panel closed");
  second.send("is it up?");
  await until(() => pi.model.requests.length > requests, "the next prompt");
  assert.equal(pi.model.requests.length, requests + 1);
  const prompt = pi.model.requests.at(-1).messages.map(textOf).join("\n");
  assert.match(prompt, /is it up\?/);
  assert.match(prompt, /\(server\): interrupted/);
  await second.exit();
});

test("a run without an interface ends its tasks when it is done", e2e, async (t) => {
  const { pi, tasks, servers } = await piWithTasks(t, { scripts: { serve: START } });
  const began = Date.now();
  const { stdout } = await pi.run(["-p", "serve"]);
  assert.match(stdout, /"status":"running"/);
  assert.ok(Date.now() - began < 10_000);
  const [{ result }] = tasks();
  assert.deepEqual([result?.status, servers()], ["cancelled", []]);
  assert.ok(existsSync(pi.project));
});
