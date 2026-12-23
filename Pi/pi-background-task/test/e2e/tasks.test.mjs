import assert from "node:assert/strict";
import test from "node:test";
import { writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { e2e, piWithTasks } from "../support/pi.mjs";

test(
  "an agent starts a build, goes on, and hears of its end; the user watches it and clears it away",
  e2e,
  async (t) => {
    const { pi, servers } = await piWithTasks(t, {
      scripts: {
        build:
          'return await tools.task_start({ command: "echo compiling; until [ -f go ]; do sleep 0.05; done; echo built", name: "build" })',
      },
    });
    const ui = pi.terminal(t, { session: "build" });
    await ui.see("fixture");
    ui.send("build");
    await ui.see(/The script said:\s+\{"taskId":"bg_[0-9a-f]+","name":"build","status":"running","exitCode":null/);
    await ui.see(/^1 bg task$/m, "the status line");
    ui.send("/bg");
    await ui.see(/Background Tasks[^]*1 task {2}current session branch[^]*> ● build/, "the panel");
    ui.key("Enter");
    await ui.see(/Latest output[^]*compiling/, "the output while it runs");
    writeFiles(pi.project, { go: "" });
    await ui.see(/> ✓ build[^]*built/, "the end, without a key pressed");
    ui.send("q");
    await ui.see(/Background tasks finished[^]*completed build bg_[^]*Heard: Background task completion:/, "the news");
    await ui.see((view) => !/^1 bg task$/m.test(view), "a status line without tasks");
    assert.equal(pi.model.requests.length, 3, "the prompt, the script's result and one message about the end");
    ui.send("/bg clear");
    await ui.see(/Delete 1 finished task record and their logs\?/);
    ui.key("Enter");
    await ui.see("Cleared 1 background task record");
    ui.send("/bg tasks all");
    await ui.see(/all project history[^]*No background tasks yet\./);
    ui.key("Escape");
    await ui.see((view) => !view.includes("Background Tasks"), "the panel closed");
    await ui.exit();
    assert.deepEqual(servers(), []);
  },
);

test(
  "in one script an agent answers a program's question, waits for it, reads what it said and stops another",
  e2e,
  async (t) => {
    const { pi } = await piWithTasks(t, {
      scripts: {
        drive: `
        const ask = await tools.task_start({ command: "printf 'name? '; read -r n; echo; echo \\"hello $n\\"; exit 5" });
        const serve = await tools.task_start({ command: "echo up; sleep 60", name: "server" });
        await tools.task_send({ taskId: ask.taskId, text: "Ada", enter: true });
        const { completed } = await tools.task_wait({ taskIds: [ask.taskId], timeoutSeconds: 20 });
        const log = await tools.task_logs({ taskId: ask.taskId, offset: -64 });
        const stopped = await tools.task_kill({ taskId: serve.taskId });
        const { tasks } = await tools.task_status({});
        return [completed[0].exitCode, /hello Ada/.test(log.text), stopped.status, tasks.map((task) => task.status)];`,
      },
    });
    const { stdout } = await pi.run(["-p", "drive"]);
    assert.match(stdout, /The script said: \[5,true,"cancelled",\["cancelled","failed"\]\]/);
    assert.equal(pi.model.requests.length, 2, "nobody is told of what the script knows already");
  },
);
