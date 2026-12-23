import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createStoredAnswers } from "../pi/answers.mjs";

let sdkPath = process.env.PI_SDK_PATH;
if (!sdkPath) {
  try {
    const root = join(homedir(), ".pi/agent/install");
    const version = readFileSync(join(root, "current-version"), "utf8").trim();
    sdkPath = join(root, "releases", version, "node_modules/@earendil-works/pi-coding-agent/dist/index.js");
  } catch {
    /* The unit test runs without a Pi installation. */
  }
}

const session = (...entries) => ({
  getLeafId: () => entries.at(-1).id,
  getEntry: (id) => {
    const at = entries.findIndex((entry) => entry.id === id);
    return { ...entries[at], parentId: entries[at - 1]?.id ?? null };
  },
});
const message = (id, role, extra = {}) => ({ type: "message", id, message: { role, ...extra } });

test("a stored answer is translated once, with its entry id, when the run ends or a queued message starts another turn", async () => {
  const seen = [];
  const answers = createStoredAnswers(async (event) => {
    seen.push(event);
  });
  const answer = message("a1", "assistant", { stopReason: "stop" });
  const ctx = { hasUI: true, sessionManager: session(message("u1", "user"), answer, { type: "custom", id: "c1" }) };
  answers.turnStart({}, ctx);
  assert.equal(seen.length, 0, "no reply ended yet");
  answers.messageEnd({ message: { role: "user" } });
  answers.messageEnd({ message: answer.message });
  assert.equal(answers.turnStart({}, ctx), undefined, "a queued message does not wait for the translation");
  assert.deepEqual(seen, [{ outcome: "completed", message: answer.message, messageEntryId: "a1" }]);
  await answers.agentEnd({}, ctx);
  assert.equal(seen.length, 1);

  answers.messageEnd({ message: answer.message });
  assert.ok(answers.turnStart({}, { ...ctx, hasUI: false }) instanceof Promise, "a one-shot run waits for it");
  answers.messageEnd({ message: answer.message });
  await answers.agentEnd(
    {},
    { hasUI: true, sessionManager: session(message("a0", "assistant"), message("u2", "user")) },
  );
  assert.equal(seen.length, 2, "a reply that was not stored is not taken for the one before it");
  answers.messageEnd({ message: answer.message });
  await answers.agentEnd(
    {},
    { hasUI: true, sessionManager: session(message("a2", "assistant", { stopReason: "aborted" })) },
  );
  assert.equal(seen.at(-1).outcome, "aborted");
});

test(
  "real Pi keeps the prompt cache warm between runs while Translator is loaded",
  {
    skip: !sdkPath && "Pi SDK not installed; set PI_SDK_PATH to run integration test",
    timeout: 30000,
  },
  async (t) => {
    const { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } = await import(
      pathToFileURL(sdkPath).href
    );
    const { fauxAssistantMessage, fauxProvider } = await import(
      pathToFileURL(join(dirname(sdkPath), "../../pi-ai/dist/index.js")).href
    );
    const dir = mkdtempSync(join(tmpdir(), "translator-cache-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    process.env.TRANSLATOR_CONFIG = join(dir, "translate.json");
    writeFileSync(process.env.TRANSLATOR_CONFIG, JSON.stringify({ enabled: false, outputEnabled: false }));
    const settingsManager = SettingsManager.inMemory({
      retry: { enabled: false },
      compaction: { enabled: false },
      cacheWarming: "idle",
    });
    const resourceLoader = new DefaultResourceLoader({
      cwd: dir,
      agentDir: dir,
      settingsManager,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      additionalExtensionPaths: [fileURLToPath(new URL("../pi/index.ts", import.meta.url))],
    });
    await resourceLoader.reload();
    assert.deepEqual(resourceLoader.getExtensions().errors, []);
    const modelRuntime = await ModelRuntime.create({
      authPath: join(dir, "auth.json"),
      modelsPath: null,
      modelsStorePath: join(dir, "models-store.json"),
      allowModelNetwork: false,
      refreshOnCreate: false,
    });
    const faux = fauxProvider({
      provider: "faux-cache",
      models: [{ id: "cached", cost: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 } }],
    });
    faux.getModel().promptCache = { short: 300 };
    modelRuntime.registerNativeProvider(faux.provider);
    faux.setResponses([fauxAssistantMessage("Done.")]);
    const { session: pi } = await createAgentSession({
      cwd: dir,
      agentDir: dir,
      modelRuntime,
      model: faux.getModel(),
      tools: ["ls"],
      resourceLoader,
      settingsManager,
      sessionManager: SessionManager.inMemory(dir),
    });
    t.after(() => pi.dispose());
    await pi.bindExtensions({ mode: "print" });
    // Pi projects an extension's message anew each time it rebuilds its list; its cache warmer compares objects.
    await pi.sendCustomMessage(
      { customType: "fixture:note", content: "A note.", display: true },
      { triggerTurn: false },
    );
    await pi.prompt("Say done.");
    assert.equal(pi.cacheWarmingStatus.state, "scheduled", pi.cacheWarmingStatus.reason);
  },
);
