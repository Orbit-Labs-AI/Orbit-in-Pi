import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { cleanUp } from "../../../../scripts/pi/testkit/cleanup.mjs";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { isAlive, RUNNER_LIMITS } from "../../src/protocol.mjs";
import { newInstanceId } from "../../src/records/names.ts";
import { TaskRegistry } from "../../src/tasks/registry.ts";

/** The runner waits for seconds, so that a slow machine is not taken for a dead Pi. Tests cannot. */
export const QUICK = Object.freeze({ ...RUNNER_LIMITS, owner: 100, timeout: 200, group: 300 });

/** A socket folder for the tmux servers of one test file. Short: macOS allows a socket's path about 104 bytes. */
export function privateTmux() {
  if (spawnSync("tmux", ["-V"]).status !== 0) throw new Error("These tests need tmux on PATH.");
  const folder = mkdtempSync("/tmp/pibg-");
  process.env.TMUX_TMPDIR = folder;
  process.on("exit", () => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

/** A registry on a real tmux; its tasks stop with the test. */
export async function tmuxTasks(t, { project, instanceId = newInstanceId(), ...options } = {}) {
  const cwd = project ?? tempDir(t);
  const registry = new TaskRegistry({ project: cwd, instanceId, limits: QUICK, ...options });
  cleanUp(t, async () => {
    await registry.stopAll().catch(() => undefined);
    registry.dispose();
  });
  await registry.open();
  return {
    project: cwd,
    instanceId,
    registry,
    start: (command, input = {}) => registry.start({ command, cwd, ...input }),
    /** The output once it passes the pattern: tmux saves it a moment after it is printed. */
    async output(task, pattern) {
      let text = "";
      const passes = async () => pattern.test((text = (await registry.logs(task.taskId)).text));
      await until(passes, () => `${pattern} in ${JSON.stringify(text)}`);
      return text;
    },
    ended: async (task, options) =>
      (await registry.wait([task.taskId], { timeoutSeconds: 15, ...options })).completed[0],
  };
}

export const gone = (pid, what = `process ${pid} is gone`) => until(() => !isAlive(pid), what, { timeoutMs: 8_000 });
