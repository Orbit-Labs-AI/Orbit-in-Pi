import assert from "node:assert/strict";
import test from "node:test";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { cleanUp } from "../../../../scripts/pi/testkit/cleanup.mjs";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import extension from "../../src/extension.ts";
import { TaskStore } from "../../src/records/store.ts";
import { instanceId } from "../../src/session/process.ts";
import { COMPLETION_MESSAGE, STARTED_ENTRY } from "../../src/transcript/entries.ts";
import { metaOf, resultOf, TASK_A } from "../support/tasks.mjs";

/** A session of the real Pi SDK with this extension and a model that says what the test tells it. */
async function piSession(t, cwd, answers) {
  const agentDir = process.env.PI_CODING_AGENT_DIR;
  const settingsManager = SettingsManager.inMemory({
    cacheWarming: "off",
    retry: { enabled: false },
    compaction: { enabled: false },
  });
  const nothing = { noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true };
  const resourceLoader = new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    noExtensions: true,
    extensionFactories: [extension],
    ...nothing,
  });
  await resourceLoader.reload();
  const model = fauxProvider({ provider: "faux-bg", models: [{ id: "probe" }] });
  const modelRuntime = await ModelRuntime.create({
    modelsPath: null,
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
  modelRuntime.registerNativeProvider(model.provider);
  model.setResponses(answers);
  const sessionManager = SessionManager.inMemory(cwd);
  const { session } = await createAgentSession({
    cwd,
    agentDir,
    settingsManager,
    resourceLoader,
    sessionManager,
    modelRuntime,
    model: model.getModel(),
    tools: [],
  });
  const errors = [];
  await session.bindExtensions({ mode: "rpc", onError: (error) => errors.push(error) });
  return { session, sessionManager, model, errors };
}

test("Esc cannot discard the news of an end, and a reload after its delivery does not repeat it", async (t) => {
  const cwd = tempDir(t);
  const held = Promise.withResolvers();
  const asked = Promise.withResolvers();
  const { session, sessionManager, model, errors } = await piSession(t, cwd, [
    async () => {
      asked.resolve();
      await held.promise;
      return fauxAssistantMessage("stopped");
    },
    fauxAssistantMessage("noted"),
  ]);
  cleanUp(t, async () => {
    held.resolve();
    await session.abort();
    session.dispose();
  });
  const prompt = session.prompt("start");
  await asked.promise;
  const record = await new TaskStore(cwd, instanceId()).create(metaOf(TASK_A, instanceId()));
  await record.finish(resultOf(TASK_A));
  sessionManager.appendCustomEntry(STARTED_ENTRY, { taskId: TASK_A });
  await session.extensionRunner.emit({ type: "session_tree" });
  session.clearQueue();
  const aborted = session.abort();
  held.resolve();
  await Promise.all([prompt, aborted]);
  const messages = () => sessionManager.getBranch().filter(({ customType }) => customType === COMPLETION_MESSAGE);
  const delivered = async () => messages().length && session.isIdle && (await record.meta()).notifiedAt;
  await until(delivered, "one message after Esc");
  // Pi can end after it stored the message and before the task's record says so.
  await record.update((meta) => ({ ...meta, notifiedAt: undefined }));
  await session.reload();
  await session.waitForIdle();
  assert.deepEqual([messages().length, model.state.callCount, errors], [1, 2, []]);
});
