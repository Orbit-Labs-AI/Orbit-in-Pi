import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { recordingPi } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { CompletionNotices } from "../../src/completions/notices.ts";
import { COMPLETION_MESSAGE } from "../../src/transcript/entries.ts";
import { fakeTasks, TASK_A, TASK_B } from "../support/tasks.mjs";

const summary = (taskId) => ({ taskId, name: taskId.slice(-1), status: "completed", exitCode: 0, logPath: "/log" });

/** Notices on a ledger that a test steers; `store` puts what was sent on the branch, as Pi does. */
function notices(t, registry = Object.assign(new EventEmitter(), { unannounced: async () => [] })) {
  const { pi, messages } = recordingPi();
  const settled = [];
  const session = { idle: true, branch: [] };
  registry.ledger ??= {
    isDue: async (taskId) => !settled.includes(taskId),
    isStillDue: (taskId) => !settled.includes(taskId),
    settle: async (taskIds) => void settled.push(...taskIds),
  };
  const ctx = { isIdle: () => session.idle, sessionManager: { getBranch: () => session.branch } };
  const notifier = new CompletionNotices(pi, registry, ctx);
  t.after(() => notifier.dispose());
  const told = () => messages.map(({ message }) => message.details.tasks.map(({ taskId }) => taskId));
  const store = () => session.branch.push(...messages.map(({ message }) => ({ type: "custom_message", ...message })));
  return { registry, notifier, messages, settled, session, told, store };
}

test("ends that come together wake the agent once, and count as told only when the session holds the message", async (t) => {
  const { registry, notifier, messages, settled, store } = notices(t);
  for (const id of [TASK_A, TASK_B]) registry.emit("ended", summary(id));
  await until(() => messages.length, "the message");
  const [{ message, options }] = messages;
  assert.deepEqual(options, { triggerTurn: true, deliverAs: "followUp" });
  assert.equal(message.customType, COMPLETION_MESSAGE);
  assert.equal(
    message.content,
    `Background task completion:\n- ${TASK_A} (a): completed, exit 0\n- ${TASK_B} (b): completed, exit 0\nUse task_logs if output is needed.`,
  );
  assert.deepEqual(settled, []);
  store();
  await notifier.settled();
  assert.deepEqual([settled, messages.length], [[TASK_A, TASK_B], 1]);
});

test("a message that Pi dropped is sent again when the run is over", async (t) => {
  const { registry, notifier, told } = notices(t);
  registry.emit("ended", summary(TASK_A));
  await notifier.flush();
  await notifier.flush();
  assert.deepEqual(told(), [[TASK_A]]);
  await notifier.settled();
  assert.deepEqual(told(), [[TASK_A], [TASK_A]]);
});

test("an end is told once, however many looks at it overlap", async (t) => {
  const { registry, notifier, told } = notices(t);
  registry.unannounced = async () => [summary(TASK_A)];
  registry.ledger.isDue = () => delay(10, true);
  registry.emit("ended", summary(TASK_A));
  await Promise.all([notifier.flush(), notifier.catchUp(), notifier.flush()]);
  await delay(180);
  assert.deepEqual(told(), [[TASK_A]]);
});

test("an end during a compaction waits here until Pi is idle, which no event tells", async (t) => {
  const { registry, notifier, session, messages, told } = notices(t);
  session.idle = false;
  registry.emit("ended", summary(TASK_A));
  await notifier.flush();
  assert.equal(messages.length, 0);
  session.idle = true;
  await until(() => messages.length, "the message once Pi is idle");
  assert.deepEqual(told(), [[TASK_A]]);
});

test("an end that waited for a run to finish is told the moment it does", async (t) => {
  const { registry, notifier, session, told } = notices(t);
  session.idle = false;
  registry.emit("ended", summary(TASK_A));
  await notifier.flush();
  session.idle = true;
  await notifier.settled();
  assert.deepEqual(told(), [[TASK_A]]);
});

test("an end that comes when Pi already replaced the session is dropped instead of ending Pi", async (t) => {
  const { registry, session, messages } = notices(t);
  Object.defineProperty(session, "idle", {
    get() {
      throw new Error("This extension ctx is stale");
    },
  });
  registry.emit("ended", summary(TASK_A));
  await delay(200);
  assert.equal(messages.length, 0);
});

test("Pi that gets busy during the check keeps the end for later; a disposed notifier says nothing", async (t) => {
  const { registry, notifier, session, messages } = notices(t);
  registry.ledger.isDue = async () => {
    session.idle = false;
    return true;
  };
  registry.emit("ended", summary(TASK_A));
  await notifier.flush();
  session.idle = true;
  notifier.dispose();
  registry.emit("ended", summary(TASK_B));
  await delay(200);
  assert.deepEqual([messages, registry.listenerCount("ended")], [[], 0]);
});

test("a stop someone asked for is no news, not even while it happens; a timeout is", async (t) => {
  const { registry, server, start, end } = fakeTasks(t);
  const stopped = await start();
  let due;
  server.terminals.send = async () => {
    await end(stopped, { status: "cancelled", exitCode: null });
    due = await registry.ledger.isDue(stopped.taskId);
  };
  await registry.stop(stopped.taskId);
  assert.equal(due, false);
  const quiet = await start({ notifyOnCompletion: false });
  await end(quiet);
  assert.equal(await registry.ledger.isDue(quiet.taskId), false);
  const late = await start();
  server.terminals.send = async () => end(late, { status: "timed_out", exitCode: null });
  await registry.stop(late.taskId, { reason: "timed_out" });
  assert.equal(await registry.ledger.isDue(late.taskId), true);
});

test("while ends are checked, a change of branch or a finished wait withdraws them", async (t) => {
  const { registry, start, end, store, branch } = fakeTasks(t);
  const tasks = [await start(), await start(), await start()];
  for (const task of tasks) {
    branch.add(task.taskId);
    await end(task);
  }
  await until(() => !registry.active, "the ends");
  const [hidden, waited, kept] = await Promise.all(tasks.map(({ taskId }) => registry.get(taskId)));
  const { notifier, told } = notices(t, registry);
  const { isDue } = registry.ledger;
  t.mock.method(registry.ledger, "isDue", async (taskId) => {
    const due = await isDue.call(registry.ledger, taskId);
    if (taskId === kept.taskId) {
      branch.delete(hidden.taskId);
      registry.refreshBranch();
      await registry.wait([waited.taskId]);
    }
    return due;
  });
  for (const task of [hidden, waited, kept]) registry.emit("ended", task);
  await notifier.flush();
  assert.deepEqual(told(), [[kept.taskId]]);
  assert.ok((await store.own(waited.taskId).meta()).notifiedAt);
});

test("a failure to enqueue does not count as a delivered completion", async (t) => {
  const registry = Object.assign(new EventEmitter(), {
    ledger: { isDue: async () => true, isStillDue: () => true, settle: async () => {} },
  });
  let attempts = 0;
  const pi = {
    sendMessage: () => {
      if (++attempts === 1) throw Error("queue not ready");
    },
  };
  const notifier = new CompletionNotices(pi, registry, { isIdle: () => true, sessionManager: { getBranch: () => [] } });
  t.after(() => notifier.dispose());
  registry.emit("ended", summary(TASK_A));
  await notifier.flush().catch(() => {});
  await notifier.flush();
  await notifier.flush();
  assert.equal(attempts, 2);
});
