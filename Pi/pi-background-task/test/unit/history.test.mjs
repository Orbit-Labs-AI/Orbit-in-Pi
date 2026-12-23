import assert from "node:assert/strict";
import { existsSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { TaskRecord } from "../../src/records/record.ts";
import { TaskStore } from "../../src/records/store.ts";
import { exitedPi, fakeTasks, plant, taskId } from "../support/tasks.mjs";

const DAY = 24 * 60 * 60 * 1_000;
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();
const PAST = exitedPi("past00");

test("the branch shows the tasks it names and those started since; the project's history shows all", async (t) => {
  const { registry, start, branch } = fakeTasks(t);
  const task = await start();
  assert.deepEqual([(await registry.list()).length, registry.liveCount()], [1, 1]);
  registry.refreshBranch();
  assert.deepEqual([(await registry.list()).length, registry.liveCount()], [0, 0], "another branch");
  assert.equal((await registry.list("all")).length, 1);
  branch.add(task.taskId);
  assert.deepEqual([(await registry.list()).length, registry.liveCount()], [1, 1], "back on the branch that names it");
});

test("records of ended tasks are read once, and the branch is walked once for a list", async (t) => {
  const { registry, project, branch } = fakeTasks(t);
  for (let n = 0; n < 12; n += 1) {
    if (n % 2) branch.add(taskId(n.toString(16)));
    plant(project, PAST, taskId(n.toString(16)), { result: {} });
  }
  await registry.open();
  const reads = t.mock.method(TaskRecord.prototype, "meta");
  const walks = t.mock.method(branch, "has");
  assert.equal((await registry.list()).length, 6);
  assert.deepEqual([reads.mock.callCount(), walks.mock.callCount()], [6, 12], "only what the branch shows is read");
  assert.equal((await registry.list("all")).length, 12);
  assert.equal((await registry.list()).length, 6);
  assert.equal(reads.mock.callCount(), 12);
});

test("clearing deletes the finished tasks of the branch that the user was asked about, and nothing else", async (t) => {
  const { registry, start, end, project } = fakeTasks(t);
  const [asked, later, running] = [await start(), await start(), await start()];
  plant(project, PAST, taskId("f"), { result: {} });
  await end(asked);
  await end(later);
  await until(() => registry.liveCount() === 1, "both ends");
  const everything = new Set([asked.taskId, running.taskId, taskId("f")]);
  assert.equal(await registry.clear(everything), 1);
  const left = (await registry.list("all")).map((task) => task.taskId);
  assert.deepEqual(left.toSorted(), [later.taskId, running.taskId, taskId("f")].toSorted());
});

test("clearing goes on when another Pi removed one of the records meanwhile", async (t) => {
  const { registry, start, end, store } = fakeTasks(t);
  const tasks = [await start(), await start(), await start()];
  for (const task of tasks) await end(task);
  await until(() => !registry.active, "the ends");
  await registry.list();
  const remove = TaskStore.prototype.remove;
  t.mock.method(TaskStore.prototype, "remove", async function removeAnotherToo(record) {
    rmSync(store.own(tasks[0].taskId).folder, { recursive: true, force: true });
    return remove.call(this, record);
  });
  await registry.clear(new Set(tasks.map(({ taskId }) => taskId)));
  assert.deepEqual(await registry.list("all"), []);
});

test("what an exited Pi left goes two weeks after the end of its last task, and nothing goes earlier", async (t) => {
  const { registry, project } = fakeTasks(t);
  const old = { result: { endedAt: ago(30) } };
  const planted = {
    old: plant(project, exitedPi("old000"), taskId(1), old),
    recent: plant(project, exitedPi("new000"), taskId(2), { result: {} }),
    unfinished: plant(project, exitedPi("run000"), taskId(3)),
    alive: plant(project, `run_20260101T000000000_p${process.ppid}_live00`, taskId(4), old),
    elsewhere: plant(project, exitedPi("vm0000"), taskId(5), { ...old, meta: { ownerHost: "a-container" } }),
    mixed: plant(project, exitedPi("mix000"), taskId(6), old),
  };
  plant(project, exitedPi("mix000"), taskId(7), { result: {} });
  await registry.open();
  const left = Object.entries(planted).filter(([, folder]) => existsSync(folder));
  assert.deepEqual(
    left.map(([name]) => name),
    ["recent", "unfinished", "alive", "elsewhere", "mixed"],
  );
});

test("what a Pi of the last two weeks left is not even read when a project opens", async (t) => {
  const { registry, project } = fakeTasks(t);
  const yesterday = ago(1).replaceAll(/[-:.Z]/g, "");
  plant(project, exitedPi("day000", yesterday), taskId(1), { result: { endedAt: ago(1) } });
  const reads = t.mock.method(TaskRecord.prototype, "meta");
  await registry.open();
  assert.equal(reads.mock.callCount(), 0);
});

test("automatic pruning never removes unrelated files or unverified instance directories", async (t) => {
  const { project, registry } = fakeTasks(t);
  const right = plant(project, PAST, taskId(1), { result: { endedAt: ago(30) } });
  const odd = join(right, "..", "notes_p99999991_backup");
  mkdirSync(odd);
  for (const dir of [right, odd]) writeFileSync(join(dir, "keep"), "safe");
  await registry.open();
  for (const dir of [right, odd]) assert.equal(existsSync(join(dir, "keep")), true);
  assert.equal(existsSync(join(right, taskId(1))), false);
});
