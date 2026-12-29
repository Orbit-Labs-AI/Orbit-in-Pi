import assert from "node:assert/strict";
import test from "node:test";
import { FakeRex } from "../../../../scripts/pi/testkit/rex.mjs";
import { RexClient } from "../../src/kit/rex/client.ts";
import { SideStrip } from "../../src/kit/rex/strip.ts";
import { paneLabel } from "../../src/panes/attach.ts";
import { TaskPanes } from "../../src/panes/panes.ts";
import { TASK_A, TASK_B, taskId } from "../support/tasks.mjs";

const PANES = Symbol.for("orbit.pi-background-task.rex-panes");
const STRIP = Symbol.for("orbit.rex.side-strip.v1");
const task = (id, name = id.slice(-1)) => ({ taskId: id, name });

/** Task panes in a Rex session of their own; `load` is what another load of the extension sees after a /reload. */
function inRex(t, { attach, saved } = {}) {
  const forget = () => {
    delete globalThis[PANES];
    delete globalThis[STRIP];
  };
  forget();
  t.after(forget);
  const rex = new FakeRex();
  const client = new RexClient({ exec: rex.exec(), block: rex.self });
  const warnings = [];
  const changes = [];
  const program = async ({ name }) => ({ label: name, command: ["/bin/tmux", "attach-session"] });
  const load = () =>
    new TaskPanes(client, {
      attach: attach ?? program,
      saved,
      changed: () => changes.push(rex.picture),
      warn: (message) => warnings.push(message),
    });
  return { rex, client, warnings, changes, load, panes: load() };
}

test("each task gets one pane, and they stack beside Pi in the order the tasks started", async (t) => {
  const { rex, panes } = inRex(t);
  const opened = await Promise.all([panes.open(task(TASK_A)), panes.open(task(TASK_B)), panes.open(task(TASK_A))]);
  assert.deepEqual([opened, rex.picture], [[true, true, false], "pi | (a / b)"]);
  assert.equal(await panes.openAll([task(TASK_A), task(taskId("c"))]), 1);
  assert.equal(rex.picture, "pi | ((a / b) / c)");
  assert.equal(rex.state.focused, FakeRex.PI);
});

test("a task pane joins the panes other packages opened beside Pi", async (t) => {
  const { rex, client, panes } = inRex(t);
  await new SideStrip(client).open({ label: "metrics", command: ["true"] });
  await panes.open(task(TASK_A));
  assert.equal(rex.picture, "pi | (metrics / a)");
  assert.equal(await panes.closeAll(), 1);
  assert.equal(rex.picture, "pi | metrics", "only its own panes close");
});

test("clicks queue behind an automatic opening, and a missing pane opens again on the first click", async (t) => {
  const { rex, panes, load, changes } = inRex(t);
  const job = task(TASK_A);
  await Promise.all([panes.open(job), panes.toggle(job)]);
  assert.deepEqual(changes, ["pi | a", "pi"]);
  assert.equal(rex.picture, "pi");
  await panes.toggle(job);
  rex.drop(rex.panes[0]);
  await load().toggle(job);
  assert.equal(rex.picture, "pi | a");
  assert.equal(rex.state.focused, FakeRex.PI);
});

test("a pane the user closed is forgotten, so the task can get one again", async (t) => {
  const { rex, panes } = inRex(t);
  await panes.open(task(TASK_A));
  rex.drop(rex.panes[0]);
  assert.equal(await panes.count(), 0);
  assert.equal(await panes.open(task(TASK_A)), true);
  assert.equal(await panes.count(), 1);
});

test("after a /reload the panes from before are still known", async (t) => {
  const { rex, panes, load } = inRex(t);
  await panes.open(task(TASK_A));
  const reloaded = load();
  assert.equal(await reloaded.open(task(TASK_A)), false);
  await reloaded.open(task(TASK_B));
  assert.equal(rex.picture, "pi | (a / b)");
  assert.deepEqual([await reloaded.closeAll(), rex.picture], [2, "pi"]);
});

test("at most eight panes open, and a click on the ninth requests the panel without an alarm", async (t) => {
  const { rex, panes, warnings } = inRex(t);
  const nine = Array.from({ length: 9 }, (_, n) => task(taskId(n)));
  assert.equal(await panes.openAll(nine), 8);
  assert.equal(rex.panes.length, 8);
  assert.deepEqual(warnings, []);
  assert.equal(await panes.toggle(nine.at(-1)), false);
  assert.equal(await panes.toggle(nine[0]), true);
  assert.equal(await panes.toggle(nine.at(-1)), true);
  assert.equal(rex.panes.length, 8);
  assert.deepEqual(warnings, []);
});

test("a task that ended meanwhile gets no pane, and a failure is told without holding up the next pane", async (t) => {
  const answers = [undefined, new Error("rex went away"), { label: "ok", command: ["true"] }];
  const { rex, panes, warnings } = inRex(t, {
    attach: async () => {
      const answer = answers.shift();
      if (answer instanceof Error) throw answer;
      return answer;
    },
  });
  const opened = [TASK_A, TASK_B, taskId("c")].map((id) => panes.open(task(id)));
  assert.deepEqual(await Promise.all(opened), [false, false, true]);
  assert.deepEqual([warnings, rex.picture], [["Task panes: rex went away"], "pi | ok"]);
});

test("an unreadable task record does not strand this shell or the next one", async (t) => {
  const closed = [];
  const saved = {
    leftovers: async () => [
      { key: TASK_A, block: "a" },
      { key: TASK_B, block: "b" },
    ],
    discard: async (_rex, block) => closed.push(block),
  };
  const { panes, warnings } = inRex(t, { saved });
  await panes.restore(
    async (id) => {
      if (id === TASK_A) throw new Error("unreadable");
      return undefined;
    },
    () => true,
  );
  assert.deepEqual(closed, ["a", "b"]);
  assert.deepEqual(warnings, ["Task panes: unreadable"]);
});

test("a tmux that hangs holds up no pane of another package", async (t) => {
  const tmux = Promise.withResolvers();
  const { rex, client, panes } = inRex(t, { attach: () => tmux.promise });
  const opening = panes.open(task(TASK_A));
  await new SideStrip(client).open({ label: "metrics", command: ["true"] });
  assert.equal(rex.picture, "pi | metrics");
  tmux.resolve(undefined);
  assert.equal(await opening, false);
});

test("a queue that an earlier load left with a failure does not block the panes", async (t) => {
  const { rex, load } = inRex(t);
  const failed = Promise.reject(new Error("an old failure"));
  failed.catch(() => undefined);
  globalThis[PANES] = { panes: new Map(), queue: failed };
  await load().open(task(TASK_A));
  assert.equal(rex.picture, "pi | a");
});

test("a pane's label is the task's name on one short line", () => {
  const long = paneLabel(task(TASK_A, `${"x".repeat(80)}-server`));
  assert.equal(long.length, 52);
  assert.match(long, /^bg: x+…x+-server$/);
  const title = paneLabel(task(TASK_A, `${"a".repeat(46)}🧑‍💻 updates`));
  assert.ok(title.isWellFormed());
  assert.doesNotMatch(title.replace("🧑‍💻", ""), /[🧑💻‍]/u);
  assert.equal(paneLabel(task(TASK_A, "")), `bg: ${TASK_A}`);
});
