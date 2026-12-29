import { join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { cleanUp } from "../../../../scripts/pi/testkit/cleanup.mjs";
import { recordingContext, recordingPi } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { setEnv, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import extension from "../../src/extension.ts";

export const PLUGIN = fileURLToPath(new URL("../..", import.meta.url));
export const PROGRAM = join(PLUGIN, "pi_notify.py");
export const DONE = { code: 0, stdout: "", stderr: "", killed: false };

/** The plugin on macOS, or on another system, whichever runs the tests. */
export function onSystem(t, value = "darwin") {
  const real = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { ...real, value });
  cleanUp(t, () => Object.defineProperty(process, "platform", real));
}

/**
 * The extension in a session. Nothing reaches macOS: `calls` are the commands it would have run, `answer` is what they
 * return.
 */
export async function session(
  t,
  { agentDir = tempDir(t), config, context, answer = async () => DONE, child, env, system } = {},
) {
  onSystem(t, system);
  setEnv(t, { PI_CODING_AGENT_DIR: agentDir, PI_SUBAGENT_CHILD: child, ...env });
  if (config) writeFiles(agentDir, { "pi-notify/config.json": config });
  const calls = [];
  const exec = (command, args, options) => {
    calls.push({ command, args, options });
    return answer(calls.length);
  };
  const api = recordingPi({ exec });
  extension(api.pi);
  const { ctx, record, expire } = recordingContext("/work/project", context);
  await api.emit("session_start", { reason: "startup" }, ctx);
  return {
    api,
    agentDir,
    calls,
    record,
    expire,
    start: () => api.emit("agent_start", {}, ctx),
    settle: (aborted = false) => api.emit("agent_settled", { aborted }, ctx),
    end: () => api.emit("session_shutdown", { reason: "new" }, ctx),
    async run(line) {
      await api.commands.get("notify").handler(line, ctx);
      await nextTurn();
    },
    get last() {
      return record.notices.at(-1);
    },
  };
}
