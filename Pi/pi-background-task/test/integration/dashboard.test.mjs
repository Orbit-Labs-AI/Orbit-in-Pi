import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { appendFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { visibleWidth } from "@earendil-works/pi-tui";
import { tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { Screen } from "../../../../scripts/pi/testkit/screen.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { showDashboard } from "../../src/dashboard/dashboard.ts";
import { TASK_A, TASK_B, taskId } from "../support/tasks.mjs";

const progress = (n) => Array.from({ length: n }, (_, i) => `progress ${i + 1}`).join("\n");

/** The real Pi screen and controls, with tasks whose output and status a test can change. */
async function panel(t, build = () => [], id) {
  const dir = tempDir(t);
  const task = (taskId, name, output = "", changes = {}) => {
    writeFiles(dir, { [taskId]: output });
    const at = new Date().toISOString();
    const state = { status: "completed", createdAt: at, endedAt: at, durationMs: 20_000, ownedByCurrentInstance: true };
    return { taskId, name, command: "npm test", cwd: "/work", logPath: join(dir, taskId), ...state, ...changes };
  };
  const tasks = Object.assign(new EventEmitter(), {
    current: build(task),
    get: async (id) => tasks.current.find((task) => task.taskId === id),
    list: t.mock.fn(async () => tasks.current),
  });
  const screen = new Screen(t);
  const custom = t.mock.method(screen.ui, "custom");
  const show = (taskId, scope = "all") => showDashboard(screen.ui, tasks, { scope, taskId, closeKey: "ctrl+shift+t" });
  const closed = show(id, id ? "all" : "session");
  const see = (text) =>
    until(
      () => screen.text.includes(text),
      () => `${text} in:\n${screen.text}`,
    );
  t.after(() => {
    if (tasks.listenerCount("changed")) screen.press("escape");
  });
  await see(id ? tasks.current.find((task) => task.taskId === id).name : "current session branch");
  return { tasks, task, screen, show, closed, custom, see };
}

test("the last output is visible on short screens, scrolls with keys, wheel and taps, and reflows on resize", async (t) => {
  const { screen, see } = await panel(t, (task) => [task(TASK_A, "build", progress(300))]);
  screen.clickOn("build");
  await see("progress 300");
  for (const [width, rows] of [
    [100, 24],
    [40, 20],
    [32, 15],
    [32, 10],
    [24, 10],
    [131, 40],
  ]) {
    screen.resize(width, rows);
    const shown = await screen.settled();
    const view = shown.join("\n");
    assert.equal(shown.length, rows);
    assert.ok(
      shown.every((line) => visibleWidth(line) <= width),
      view,
    );
    assert.match(view, /progress 300/, view);
    assert.ok(view.match(/progress/g).length >= rows - 10, view);
    assert.match(view, /\$ npm test/);
    assert.match(view, /Esc close/);
    if (width >= 32) assert.match(view, /PgUp\s+PgDn/, "a finger turns the page without going through More");
  }
  screen.press("pageUp");
  assert.doesNotMatch(screen.text, /progress 300/);
  screen.clickOn("PgDn");
  assert.match(screen.text, /progress 300/);
  screen.wheel(-1, 4, 15);
  assert.doesNotMatch(screen.text, /progress 300/);
  screen.press("end");
  await see("progress 300");
  screen.press("home");
  assert.match(screen.text, /progress 1\n/);
  screen.press("down");
  assert.doesNotMatch(screen.text, /progress 1\n/);
});

test("details give the full name, ID, command and paths without sending control sequences to the terminal", async (t) => {
  const name = "a task with a long distinctive name in 中文 🧑‍💻";
  const cwd = `/workspace/example/${"nested/".repeat(12)}project`;
  const command = `npm test ${"b".repeat(120)} --last-option`;
  const { screen, tasks, see } = await panel(t, (task) => [
    task(TASK_A, name, "hello\n", { cwd, command: command + "\u001b]52;c;aGk=\u0007", attachCommand: "tmux attach" }),
  ]);
  screen.resize(32, 15);
  screen.press("enter");
  await see("hello");
  screen.clickOn("info");
  let all = "";
  for (let i = 0; i < 80; i++) {
    const lines = screen.rows;
    assert.ok(lines.every((line) => visibleWidth(line) <= 32));
    const body = lines.filter((line) => line && !line.includes("Esc close") && !line.startsWith("─")).join("\n");
    const previous = all.split("\n").filter(Boolean);
    const next = body.split("\n");
    if (next[0] === previous.at(-1)) next.shift();
    all += "\n" + next.join("\n");
    if (body.includes("tmux attach")) break;
    screen.press("pageDown");
  }
  assert.doesNotMatch(all, /52;c/);
  const compact = (text) => text.replace(/\s+/g, "");
  for (const value of [TASK_A, name, cwd, command, tasks.current[0].logPath, "tmux attach"])
    assert.ok(compact(all).includes(compact(value)), `${value} in:\n${all}`);
  screen.press("i");
  await see("hello");
  screen.press("enter");
  assert.match(screen.text, /Background Tasks/);
});

test("a long list keeps its selection and aligned columns across updates, read failures, and the return from details", async (t) => {
  const { screen, tasks, task, see } = await panel(t, (make) =>
    Array.from({ length: 40 }, (_, n) => make(taskId(n), n % 2 ? `task ${n}.` : `第${n}个后台任务`, `of ${n}`)),
  );
  screen.resize(40, 20);
  screen.press("end");
  assert.match(screen.text, /40\/40/);
  const rows = screen.rows.filter((row) => row.includes("20s"));
  assert.ok(rows.length > 4);
  assert.equal(new Set(rows.map((line) => visibleWidth(line))).size, 1);
  screen.press("enter");
  await see("of 39");
  tasks.current.unshift(task(TASK_B, "newest"));
  tasks.emit("changed");
  await new Promise(setImmediate);
  screen.press("enter");
  await see("41/41");
  assert.match(screen.text, /› ✓ +task 39\./);
  tasks.list = async () => {
    throw new Error("EMFILE");
  };
  screen.press("r");
  await see("EMFILE");
  assert.match(screen.text, /› ✓ +task 39\./);
});

test("a pending refresh respects a newer selection and an empty list says so", async (t) => {
  const { screen, tasks, see } = await panel(t, (task) => [task(TASK_A, "first"), task(TASK_B, "second")]);
  const next = Promise.withResolvers();
  tasks.list = () => next.promise;
  tasks.emit("changed");
  screen.press("down");
  next.resolve(tasks.current);
  await new Promise(setImmediate);
  assert.match(screen.text, /› ✓ +second/);
  tasks.list = async () => [];
  tasks.emit("changed");
  await see("No background tasks yet.");
  assert.match(screen.text, /0 tasks/);
});

test("a tap on another task switches the open panel, and a second tap or the shortcut closes it again", async (t) => {
  const { screen, tasks, show, see, closed, custom } = await panel(
    t,
    (task) => [task(TASK_A, "first", "of first"), task(TASK_B, "second", "of second")],
    TASK_A,
  );
  await see("of first");
  screen.belowInput.addChild({
    render: () => ["task tray"],
    invalidate() {},
    handleMouse({ type }) {
      if (type === "press") void show(TASK_B);
      return { handled: true };
    },
  });
  await screen.settled();
  screen.clickOn("task tray");
  await see("of second");
  assert.doesNotMatch(screen.text, /of first/);
  assert.equal(tasks.list.mock.callCount(), 0);
  await show();
  await see("all project history");
  assert.equal(custom.mock.callCount(), 1);
  await show(TASK_B);
  await see("of second");
  screen.clickOn("task tray");
  await closed;
  assert.equal(tasks.listenerCount("changed"), 0);
  for (const again of [() => screen.type("\x1b[116;6u"), () => void show()]) {
    const next = show();
    await see("all project history");
    again();
    await next;
  }
  assert.doesNotMatch(screen.text, /Background Tasks/);
});

test("a progress line longer than a page shows its last state, and even two bytes before a page can be read", async (t) => {
  const files = Array.from({ length: 1850 }, (_, i) => `\r${i + 1} of 1850 files`).join("");
  const { screen, see } = await panel(t, (task) => [
    task(TASK_A, "copy", `${files}\ndone\n`),
    task(TASK_B, "build", `1\n${"x".repeat(98)}\n`.padEnd(32 * 1024 + 1, "y")),
  ]);
  screen.press("enter");
  await see("done");
  const end = /^ {2}1850 of 1850 files\n {2}done$/m;
  assert.match(screen.text, end);
  screen.press("home");
  await see("] newer");
  screen.press("]");
  await see("done");
  assert.match(screen.text, end);
  screen.press("enter", "down", "enter");
  await see("[ older");
  screen.press("[");
  await see("] newer");
  assert.match(screen.text, /^ {2}1$/m);
});

test("reading a long log back goes on line by line where it was, pauses updates, and returns to the live end", async (t) => {
  const steps = Array.from({ length: 9000 }, (_, i) => `第 ${i + 1} 步`);
  const { screen, tasks, see } = await panel(t, (task) => [
    task(TASK_A, "build", steps.join("\n"), { status: "running", endedAt: undefined }),
  ]);
  const shown = () => screen.rows.slice(4, -4).filter(Boolean);
  const whole = (at) =>
    assert.deepEqual(
      shown(),
      steps.slice(at, at + shown().length).map((step) => `  ${step}`),
    );
  screen.press("enter");
  await see("第 9000 步");
  screen.press("pageUp");
  const reading = shown();
  appendFileSync(tasks.current[0].logPath, "\nmore".repeat(100));
  tasks.emit("changed");
  await delay(50);
  assert.deepEqual(shown(), reading, "new output does not move what the user reads");
  for (let before; before !== screen.text;) {
    before = screen.text;
    screen.press("pageUp");
  }
  const first = Number(/第 (\d+) 步/.exec(shown()[0])?.[1]) - 1;
  whole(first);
  screen.press("[");
  await see(`${steps[first - 1]}\n`);
  whole(first - shown().length);
  screen.press("]");
  await see(`${steps[first]}\n`);
  whole(first);
  appendFileSync(tasks.current[0].logPath, "\nnew result\n");
  tasks.emit("changed");
  await new Promise(setImmediate);
  assert.doesNotMatch(screen.text, /new result/);
  screen.press("home");
  await see(`${steps[0]}\n`);
  screen.press("end");
  await see("new result");
  rmSync(tasks.current[0].logPath);
  screen.press("r");
  await see("Cannot read output");
  screen.press("escape");
  assert.equal(tasks.listenerCount("changed"), 0);
});
