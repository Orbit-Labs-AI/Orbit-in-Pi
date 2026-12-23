import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { cleanUp } from "../../../../scripts/pi/testkit/cleanup.mjs";
import { recordingContext, recordingPi } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { setEnv, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import extension from "../../src/extension.ts";

/** The extension as Pi loads it, with an agent folder of its own; `config` is what the user stored. */
export function loaded(t, { config, env = {}, ...pi } = {}) {
  const agentDir = tempDir(t);
  setEnv(t, { PI_CODING_AGENT_DIR: agentDir, REX_BLOCK: undefined, ...env });
  if (config) writeFiles(agentDir, { "pi-background-task/config.json": config });
  const api = recordingPi(pi);
  extension(api.pi);
  return { api, agentDir, configFile: join(agentDir, "pi-background-task", "config.json") };
}

/** A session on top of it: `run` types a /bg command, `call` uses a tool, `last` is what the user was told last. */
export async function session(t, { context, ...options } = {}) {
  const app = loaded(t, options);
  const project = join(app.agentDir, "project");
  mkdirSync(project);
  const { ctx, record, expire } = recordingContext(project, context);
  cleanUp(t, () => app.api.emit("session_shutdown", { reason: "quit" }, ctx));
  await app.api.emit("session_start", { reason: "startup" }, ctx);
  const command = app.api.commands.get("bg");
  return {
    ...app,
    project,
    ctx,
    record,
    expire,
    run: (line) => command.handler(line, ctx),
    complete: async (prefix) => (await command.getArgumentCompletions(prefix))?.map(({ value }) => value),
    call: (tool, params, onUpdate) => app.api.tools.get(tool).execute("call", params, undefined, onUpdate, ctx),
    get last() {
      return record.notices.at(-1);
    },
  };
}
