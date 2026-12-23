import { join } from "node:path";
import { recordingContext, recordingPi } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { setEnv, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import metricsExtension from "../../index.ts";

/** An agent folder of its own for one test, holding this config.json and these further files. */
export function agentFolder(t, { config, files = {} } = {}) {
  const agentDir = tempDir(t, "pi-metrics-agent-");
  setEnv(t, { PI_CODING_AGENT_DIR: agentDir });
  writeFiles(agentDir, { ...(config === undefined ? {} : { "pi-metrics/config.json": config }), ...files });
  return { agentDir, configFile: join(agentDir, "pi-metrics", "config.json") };
}

/** The extension as Pi loads it, with what it registered and what it told the user; `run` types /metrics commands. */
export function loadedExtension({ pi: overrides, ...context } = {}) {
  const host = recordingPi(overrides);
  metricsExtension(host.pi);
  const { ctx, record } = recordingContext("/tmp/project", context);
  const command = host.commands.get("metrics");
  return {
    ...host,
    ctx,
    record,
    complete: async (typed) => (await command.getArgumentCompletions(typed))?.map(({ value }) => value) ?? [],
    /** Runs `/metrics <args>` and returns what the user was told last. */
    async run(args) {
      await command.handler(args, ctx);
      return record.notices.at(-1);
    },
  };
}
