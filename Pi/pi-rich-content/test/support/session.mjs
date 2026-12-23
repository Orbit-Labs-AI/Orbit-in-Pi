import assert from "node:assert/strict";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setEnv } from "../../../../scripts/pi/testkit/files.mjs";
import { loadExtensions } from "../../../../scripts/pi/testkit/sdk.mjs";
import { sdk } from "./host.mjs";

/** Pi's real command context, with just the terminal dialogs supplied by the test. */
export async function richSession(t, dir, ui = {}) {
  setEnv(t, { PI_CODING_AGENT_DIR: dir });
  sdk.initTheme("dark", false);
  const settings = sdk.SettingsManager.create(dir, dir, { projectTrusted: false });
  const manager = sdk.SessionManager.inMemory(dir);
  const entry = fileURLToPath(new URL("../../index.ts", import.meta.url));
  const { resourceLoader, errors } = await loadExtensions(dir, dir, settings, [entry]);
  // Unlike openFauxSession, start directly in the TUI, before Pi freezes the active tools.
  const modelRuntime = await sdk.ModelRuntime.create({
    authPath: join(dir, "auth.json"),
    modelsPath: null,
    modelsStorePath: join(dir, "models.json"),
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
  const { session } = await sdk.createAgentSession({
    cwd: dir,
    agentDir: dir,
    resourceLoader,
    settingsManager: settings,
    sessionManager: manager,
    modelRuntime,
    model: modelRuntime.getModels()[0],
    noTools: true,
  });
  assert.deepEqual(errors, []);
  t.after(async () => {
    await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    session.dispose();
  });
  const notifications = [],
    choices = [];
  const uiContext = {
    ...session.extensionRunner.getUIContext(),
    notify(message, level) {
      notifications.push({ message, level });
    },
    async select(_title, labels) {
      const choice = choices.shift();
      return choice ? labels.find((label) => label.includes(choice)) : undefined;
    },
    setWidget() {},
    ...ui,
  };
  await session.bindExtensions({ mode: "tui", uiContext, onError: (error) => errors.push(error) });
  const run = async (args) => {
    const runner = session.extensionRunner;
    return runner.getCommand("rich").handler(args, runner.createCommandContext());
  };
  return { session, manager, notifications, choices, errors, rich: run, copy: (args) => run(("copy " + args).trim()) };
}
