import assert from "node:assert/strict";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { cleanUp } from "../../../../scripts/pi/testkit/cleanup.mjs";
import { plainTheme } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { readJson, setEnv, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));

/** Nothing the session starts by itself. */
const SETTINGS = { retry: { enabled: false }, compaction: { enabled: false }, cacheWarming: "off" };

/** A model nobody asks. */
const IDLE = {
  baseUrl: "http://127.0.0.1:1/v1",
  api: "openai-completions",
  apiKey: "synthetic",
  models: [
    {
      id: "idle",
      name: "Idle",
      reasoning: false,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 10_000,
      maxTokens: 1_000,
    },
  ],
};

/**
 * A session of the installed Pi SDK with this package alone, over a throw-away agent folder with `files` in it.
 * `flags` are the command line's, `settings` go over those of a session that does nothing by itself, `faux` is a scripted provider whose model the session uses, and `tools` are the only
 * tools it has. Its interface records what it is told and says yes to every question.
 */
export async function startSession(t, files = {}, { mode = "rpc", flags = {}, settings = {}, faux, tools = [] } = {}) {
  const agentDir = writeFiles(tempDir(t), files);
  setEnv(t, { PI_CODING_AGENT_DIR: agentDir });
  const settingsManager = SettingsManager.inMemory({ ...SETTINGS, ...settings });
  const resourceLoader = new DefaultResourceLoader({
    cwd: agentDir,
    agentDir,
    settingsManager,
    noExtensions: true,
    additionalExtensionPaths: [PACKAGE],
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
  });
  await resourceLoader.reload();
  const { extensions, errors } = resourceLoader.getExtensions();
  assert.deepEqual(errors, []);
  const runtime = await ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath: join(agentDir, "models.json"),
    modelsStorePath: join(agentDir, "models-store.json"),
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
  cleanUp(t, () => runtime.dispose());
  runtime.registerProvider("fixture", IDLE);
  if (faux) runtime.registerNativeProvider(faux.provider);
  const { session } = await createAgentSession({
    cwd: agentDir,
    agentDir,
    modelRuntime: runtime,
    model: faux ? faux.getModel() : runtime.getModel("fixture", "idle"),
    tools: tools.map(({ name }) => name),
    customTools: tools,
    resourceLoader,
    settingsManager,
    sessionManager: SessionManager.inMemory(agentDir),
  });
  cleanUp(t, async () => {
    try {
      await session.abort();
      await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    } finally {
      session.dispose();
    }
  });
  const record = { notices: [], questions: [], errors: [] };
  for (const [name, value] of Object.entries(flags)) session.extensionRunner.setFlagValue(name, value);
  await session.bindExtensions({
    mode,
    onError: (error) => record.errors.push(error),
    uiContext: {
      theme: plainTheme,
      notify: (message, level = "info") => void record.notices.push({ message, level }),
      confirm: async (title, message) => (record.questions.push({ title, message }), true),
      setStatus: () => undefined,
    },
  });
  t.after(() => assert.deepEqual(record.errors, [], "no handler of the package failed"));
  return {
    agentDir,
    runtime,
    session,
    extension: extensions[0],
    ...record,
    file: (name) => join(agentDir, name),
    config: () => readJson(join(agentDir, "pi-models", "config.json")),
    write: (more) => writeFiles(agentDir, more),
  };
}
