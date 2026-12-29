import { writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { cleanUp } from "../../../../scripts/pi/testkit/cleanup.mjs";
import { tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { endMark } from "../../src/protocol.mjs";
import { newInstanceId, sessionName, socketName } from "../../src/records/names.ts";
import { TaskStore } from "../../src/records/store.ts";
import { TaskRegistry } from "../../src/tasks/registry.ts";

/** A task id that reads as what it stands for: `taskId("a")`. */
export const taskId = (digit) => `bg_${String(digit).padStart(32, "0")}`;
export const TASK_A = taskId("a");
export const TASK_B = taskId("b");

/** The id of a Pi that exited: no process has such a pid. */
export const exitedPi = (suffix, start = "20260101T000000000") => `run_${start}_p99999991_${suffix}`;

/** A record as this package writes it. */
export const metaOf = (id, instanceId, changes = {}) => ({
  schemaVersion: 1,
  taskId: id,
  ownerInstanceId: instanceId,
  ownerHost: hostname(),
  visibilityScope: "session-tree",
  sessionName: sessionName(id),
  socketName: socketName(instanceId),
  name: "earlier",
  command: "true",
  cwd: "/",
  shell: "/bin/sh",
  status: "running",
  createdAt: "2026-01-01T00:00:00.000Z",
  notifyOnCompletion: true,
  ...changes,
});

export const resultOf = (id, changes = {}) => ({
  schemaVersion: 1,
  taskId: id,
  status: "completed",
  exitCode: 0,
  signal: null,
  endedAt: new Date().toISOString(),
  ...changes,
});

/** Puts a record into a project as another Pi process left it; returns the folder of that process. */
export function plant(project, instanceId, id, { meta, result, log = "" } = {}) {
  const folder = join(project, ".pi", "background-tasks", "instances", instanceId);
  writeFiles(join(folder, id), {
    "meta.json": metaOf(id, instanceId, meta),
    "output.log": log,
    ...(result ? { "result.json": resultOf(id, result) } : {}),
  });
  return folder;
}

/** Terminals in memory that count what is asked of them: for the logic above tmux. */
export class FakeServer {
  sessions = new Set();
  calls = { start: 0, exists: 0, leader: 0, close: 0, sent: [] };
  available = true;
  /** The pid that stands for a task's runner, as tmux tells it. */
  runner = undefined;
  /** Replaces what a terminal does, such as `{ exists: async () => { throw … } }`. */
  terminals = {};

  assertAvailable() {
    if (!this.available) throw new Error("tmux is required but was not found in PATH");
  }

  async start({ session, log }) {
    // It prints nothing, so its log is whole from the start.
    writeFileSync(endMark(log), "");
    this.calls.start += 1;
    this.sessions.add(session);
    return this.runner;
  }

  terminal(session) {
    const built = {
      exists: async () => {
        this.calls.exists += 1;
        return this.sessions.has(session);
      },
      send: async (text, keys) => void this.calls.sent.push({ session, text, keys }),
      screen: async () => "\u001b[1mscreen\u001b[0m",
      leader: async () => {
        this.calls.leader++;
        return this.sessions.has(session) ? (this.runner ?? 99_999_991) : undefined;
      },
      close: async () => {
        this.calls.close += 1;
        this.sessions.delete(session);
      },
      save: async () => undefined,
    };
    const now = (name) => [name, (...args) => (this.terminals[name] ?? built[name])(...args)];
    return { attachCommand: `attach ${session}`, ...Object.fromEntries(Object.keys(built).map(now)) };
  }
}

/** A registry on fake terminals. `end` lets a task end as its runner does it. */
export function fakeTasks(
  t,
  { project = tempDir(t), instanceId = newInstanceId(), server = new FakeServer(), ...options } = {},
) {
  const branch = options.branch ?? new Set();
  const registry = new TaskRegistry({
    project,
    instanceId,
    everyMs: 20,
    server: () => server,
    ...options,
    branch: () => branch,
  });
  cleanUp(t, () => registry.dispose());
  const store = new TaskStore(project, instanceId);
  return {
    project,
    instanceId,
    server,
    branch,
    registry,
    store,
    start: (input = {}) => registry.start({ command: "true", cwd: project, ...input }),
    async end(task, { status = "completed", exitCode = 0 } = {}) {
      server.sessions.delete(sessionName(task.taskId));
      await store.own(task.taskId).finish({ status, exitCode, signal: null });
    },
  };
}
