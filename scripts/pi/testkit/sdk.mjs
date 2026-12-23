import { realpathSync } from "node:fs";
import { join } from "node:path";
import { fauxProvider } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, ModelRuntime } from "@earendil-works/pi-coding-agent";

export async function loadExtensions(dir, agentDir, settingsManager, extensionPaths) {
  const resourceLoader = new DefaultResourceLoader({
    cwd: dir,
    agentDir,
    settingsManager,
    noExtensions: true,
    additionalExtensionPaths: extensionPaths,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
  });
  await resourceLoader.reload();
  const errors = resourceLoader.getExtensions().errors.map((item) => item.error);

  const { extensions } = resourceLoader.getExtensions();
  for (const path of extensionPaths) {
    if (!extensions.some((item) => realpathSync(item.resolvedPath) === realpathSync(path)))
      errors.push(`Extension not loaded: ${path}`);
  }
  return { resourceLoader, errors };
}

const PRICES = { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 };

export async function openFauxSession(dir, agentDir, settingsManager, sessionManager, extensionPaths) {
  const { resourceLoader, errors } = await loadExtensions(dir, agentDir, settingsManager, extensionPaths);
  const modelRuntime = await ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath: null,
    modelsStorePath: join(agentDir, "models-store.json"),
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
  const faux = fauxProvider({
    provider: "faux-cache",
    models: [{ id: "cached", cost: PRICES, contextWindow: 1_000_000 }],
  });
  faux.getModel().promptCache = { short: 300, long: 3600 };
  modelRuntime.registerNativeProvider(faux.provider);
  const { session } = await createAgentSession({
    cwd: dir,
    agentDir,
    modelRuntime,
    model: faux.getModel(),
    tools: ["ls"],
    resourceLoader,
    settingsManager,
    sessionManager,
  });
  await session.bindExtensions({ mode: "print", onError: (error) => errors.push(`${error.event}: ${error.error}`) });

  return { session, errors, faux };
}
