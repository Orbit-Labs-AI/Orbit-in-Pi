import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import test from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { plainTheme } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { TaskDashboard } from "../../src/dashboard/dashboard.ts";
import { TASK_A, TASK_B, taskId } from "../support/tasks.mjs";

const [UP, DOWN, ENTER] = ["\u001b[A", "\u001b[B", "\r"];

/** The panel on a list that a test changes; `screen` is what it draws. */
async function panel(t, build = () => []) {
  const dir = tempDir(t);
  const task = (id, name, output = "", changes = {}) => {
    writeFiles(dir, { [id]: output });
    const at = new Date().toISOString();
    const state = { status: "completed", createdAt: at, endedAt: at, durationMs: 20_000, ownedByCurrentInstance: true };
    return { taskId: id, name, command: "npm test", cwd: "/work", logPath: join(dir, id), ...state, ...changes };
  };
  const tasks = Object.assign(new EventEmitter(), { current: build(task), list: async () => tasks.current });
  const seen = { closed: 0 };
  const options = { tasks, scope: "session", paint: plainTheme, redraw() {}, close: () => (seen.closed += 1) };
  const dashboard = new TaskDashboard(options);
  t.after(() => dashboard.dispose());
  await dashboard.open();
  const screen = (width = 100) => dashboard.render(width).join("\n");
  return {
    dashboard,
    tasks,
    task,
    seen,
    screen,
    press: (...keys) => keys.forEach((key) => dashboard.handleInput(key)),
  };
}

test("the details of a task fit every terminal, and long values keep their indent", async (t) => {
  const cwd = `/workspace/example/${"nested/".repeat(12)}project`;
  const { dashboard, screen, press } = await panel(t, (task) => [
    task(TASK_A, "a task with a moderately descriptive name", "a\tlong output line ".repeat(40), {
      cwd,
      attachCommand: "tmux attach",
    }),
  ]);
  press(ENTER);
  await until(() => screen().includes("Latest output"), "the output");
  for (const width of [1, 8, 20, 40, 80, 131]) {
    dashboard.invalidate();
    for (const line of dashboard.render(width))
      assert.ok(visibleWidth(line) <= width, `${visibleWidth(line)} > ${width}: ${line}`);
  }
  for (const label of ["╭─ Command", "  Cwd", "  Attach", "  Log", "╭─ Latest output"])
    assert.ok(screen().includes(label), label);
  const lines = screen(60).split("\n");
  const value = lines.slice(lines.indexOf("  Cwd") + 1, lines.indexOf("  Attach"));
  assert.ok(value.length > 1 && value.every((line) => line.startsWith("    ")), value.join("\n"));
});

test("the list follows the tasks and keeps the selection, also when it cannot be read for a moment", async (t) => {
  const { tasks, task, screen, press, dashboard } = await panel(t, (build) => [
    build(TASK_A, "first"),
    build(TASK_B, "second"),
  ]);
  press(DOWN);
  tasks.current = [task(taskId("c"), "newest"), ...tasks.current];
  tasks.emit("changed");
  await until(() => screen().includes("3 tasks"), "the new task");
  assert.match(screen(), /^ > .* second/m);
  tasks.list = async () => {
    throw new Error("EMFILE");
  };
  await dashboard.refresh();
  assert.match(screen(), /^ > .* second/m);
});

test("moving the selection shows the output of that task, never one that answers late", async (t) => {
  const { screen, press } = await panel(t, (task) => [
    task(TASK_A, "first", "of first\n"),
    task(TASK_B, "second", "of second\n"),
  ]);
  press(ENTER, DOWN);
  await until(() => /of second/.test(screen()), "the second output");
  press(UP);
  await until(() => /of first/.test(screen()), "the first output");
  assert.doesNotMatch(screen(), /of second/);
  press(ENTER);
  await until(() => !screen().includes("Latest output"), "closed details");
});

test("a long list scrolls with the selection, and wide characters keep the columns in line", async (t) => {
  const { dashboard, screen, press } = await panel(t, (task) =>
    Array.from({ length: 40 }, (_, n) => task(taskId(n), n % 2 ? `task ${n}` : `第${n}个后台任务：编译并运行全部测试`)),
  );
  assert.ok(dashboard.render(100).length < 25, "it stays shorter than the screen");
  assert.ok(screen().includes("(1/40)"));
  press(...Array(39).fill(DOWN));
  await until(() => screen().includes("(40/40)"), "the last row");
  const rows = screen()
    .split("\n")
    .filter((line) => line.includes("bg_"));
  assert.equal(rows.length, 12);
  assert.match(rows.at(-1), /^ > .*task 39/);
  assert.equal(new Set(rows.map((line) => visibleWidth(line.slice(0, line.indexOf("bg_"))))).size, 1);
});

test("a command with control sequences cannot steer the terminal, and an empty list says so", async (t) => {
  const { tasks, screen, press, dashboard } = await panel(t, (task) => [
    task(TASK_A, "x", "", { command: "printf '\u001b]52;c;aGk=\u0007'" }),
  ]);
  press(ENTER);
  await until(() => screen().includes("Command"), "the details");
  assert.doesNotMatch(screen(), /52;c/);
  tasks.current = [];
  await dashboard.refresh();
  assert.match(screen(), /0 tasks[^]*No background tasks yet\./);
});

test("closing the panel stops everything it listened to", async (t) => {
  const { tasks, seen, press } = await panel(t);
  assert.equal(tasks.listenerCount("changed"), 1);
  press("q");
  assert.deepEqual([seen.closed, tasks.listenerCount("changed")], [1, 0]);
});

test("a pending list refresh respects a newer selection", async (t) => {
  const { press, screen, dashboard, tasks } = await panel(t, (task) => [task(TASK_A, "first"), task(TASK_B, "second")]);
  const next = Promise.withResolvers();
  tasks.list = () => next.promise;
  const pending = dashboard.refresh();
  press(DOWN);
  next.resolve(tasks.current);
  await pending;
  assert.match(screen(), /^ > .* second/m);
});
