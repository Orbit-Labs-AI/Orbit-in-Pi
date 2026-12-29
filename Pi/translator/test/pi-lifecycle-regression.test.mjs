import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { takeExitCode } from "./fixtures/exit-code.mjs";

let sdkPath = process.env.PI_SDK_PATH;
if (!sdkPath) {
  try {
    const root = join(homedir(), ".pi/agent/install");
    const version = readFileSync(join(root, "current-version"), "utf8").trim();
    sdkPath = join(root, "releases", version, "node_modules/@earendil-works/pi-coding-agent/dist/index.js");
  } catch {
    /* Host-dependent tests explicitly skip without Pi. */
  }
}
const available = sdkPath && existsSync(sdkPath);
const extensionPath = fileURLToPath(new URL("../pi/index.ts", import.meta.url));
const isTranslation = (request) => JSON.stringify(request.messages[0] ?? "").includes("prompt translator");
const isOutputTranslation = (request) => JSON.stringify(request.messages[0] ?? "").includes("response translator");
const previews = (manager) => manager.getEntries().filter((entry) => entry.customType === "prompt-translation");
const deferred = () => Promise.withResolvers();

// All model traffic stays on loopback. Do not read the user's settings or auth.
// A UI that draws nothing. With a UI, Pi ends an interrupted turn without waiting
// for its answer's translation, as the terminal does.
const silentUI = {
  ...Object.fromEntries(
    [
      "select",
      "confirm",
      "input",
      "notify",
      "setStatus",
      "setWorkingMessage",
      "setWorkingVisible",
      "setWorkingIndicator",
      "setHiddenThinkingLabel",
      "setWidget",
      "setFooter",
      "setHeader",
      "setTitle",
      "custom",
      "pasteToEditor",
      "setEditorText",
      "editor",
      "addAutocompleteProvider",
      "setEditorComponent",
      "getEditorComponent",
      "getTheme",
      "setTheme",
      "getToolsExpanded",
      "setToolsExpanded",
    ].map((name) => [name, () => undefined]),
  ),
  onTerminalInput: () => () => undefined,
  getEditorText: () => "",
  getAllThemes: () => [],
};

async function fixture(t, { outputEnabled = false, mode = "print", ui = false } = {}) {
  const sdk = await import(pathToFileURL(sdkPath).href);
  const dir = mkdtempSync(join(tmpdir(), "pi-translation-lifecycle-"));
  const saved = Object.fromEntries(["TRANSLATOR_CONFIG", "TRANSLATOR_DISABLE"].map((key) => [key, process.env[key]]));
  process.env.TRANSLATOR_CONFIG = join(dir, "translation.json");
  delete process.env.TRANSLATOR_DISABLE;
  writeFileSync(
    process.env.TRANSLATOR_CONFIG,
    JSON.stringify({ cacheEnabled: false, timeoutMs: 10000, outputEnabled }),
  );
  const requests = [],
    errors = [],
    inputSignals = [],
    sessions = [],
    runtimes = [];
  const started = deferred(),
    inputStarted = deferred(),
    release = deferred(),
    disconnected = deferred();
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const request = JSON.parse(body);
    requests.push(request);
    if (isTranslation(request) || isOutputTranslation(request)) {
      res.on("close", () => disconnected.resolve());
      started.resolve();
      if (isTranslation(request)) inputStarted.resolve();
      await release.promise;
    }
    if (res.destroyed) return;
    const text = isTranslation(request)
      ? "Please check the pending request."
      : isOutputTranslation(request)
        ? "完成的回答。"
        : "OK";
    const chunk = (delta, finish_reason) =>
      JSON.stringify({
        id: "lifecycle",
        object: "chat.completion.chunk",
        created: 1,
        model: "local",
        choices: [{ index: 0, delta, finish_reason }],
      });
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end(
      `data: ${chunk({ role: "assistant", content: text }, null)}\n\ndata: ${chunk({}, "stop")}\n\ndata: [DONE]\n\n`,
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    for (const runtime of runtimes) await runtime.dispose();
    for (const session of sessions) session.dispose();
    release.resolve();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  });
  const modelRuntime = await sdk.ModelRuntime.create({
    authPath: join(dir, "auth.json"),
    modelsPath: null,
    modelsStorePath: join(dir, "models-store.json"),
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
  modelRuntime.registerProvider("lifecycle-fixture", {
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    api: "openai-completions",
    apiKey: "local-test-only",
    models: [
      {
        id: "local",
        name: "Local lifecycle fixture",
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128000,
        maxTokens: 4096,
      },
    ],
  });
  const create = async (manager = sdk.SessionManager.inMemory(dir)) => {
    const settingsManager = sdk.SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } });
    const services = await sdk.createAgentSessionServices({
      cwd: dir,
      agentDir: join(dir, "agent"),
      settingsManager,
      modelRuntime,
      resourceLoaderOptions: {
        additionalExtensionPaths: [extensionPath],
        noExtensions: true,
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        noContextFiles: true,
        systemPrompt: "Local lifecycle test",
        appendSystemPromptOverride: () => [],
        extensionFactories: [
          (pi) => {
            pi.on("input", (_event, ctx) => {
              inputSignals.push(ctx.signal);
            });
          },
        ],
      },
    });
    assert.deepEqual(services.resourceLoader.getExtensions().errors, []);
    const result = await sdk.createAgentSessionFromServices({
      services,
      sessionManager: manager,
      model: modelRuntime.getModel("lifecycle-fixture", "local"),
      noTools: "all",
      thinkingLevel: "off",
    });
    sessions.push(result.session);
    await result.session.bindExtensions({
      mode,
      ...(ui && { uiContext: silentUI }),
      onError: (error) => errors.push(error),
    });
    const cancel = async () => {
      const extension = services.resourceLoader
        .getExtensions()
        .extensions.find((entry) => entry.shortcuts.has(process.platform === "darwin" ? "ctrl+shift+k" : "ctrl+alt+c"));
      assert.deepEqual([...extension.commands.keys()], ["translator"]);
      await extension.shortcuts
        .get(process.platform === "darwin" ? "ctrl+shift+k" : "ctrl+alt+c")
        .handler(result.session.extensionRunner.createContext());
    };
    return { ...result, manager, services, cancel, diagnostics: services.diagnostics };
  };
  return {
    ...sdk,
    dir,
    create,
    requests,
    errors,
    inputSignals,
    started,
    inputStarted,
    release,
    disconnected,
    runtimes,
  };
}

const options = { skip: !available && "Pi SDK not installed; set PI_SDK_PATH", timeout: 20000 };

test(
  "real SDK reload during pending input fails closed, with no late entry in the reloaded runtime",
  options,
  async (t) => {
    const f = await fixture(t);
    const { session, manager } = await f.create();
    let disposition;
    const pending = session.prompt("请检查等待中的请求。", {
      preflightResult: (value) => {
        disposition = value;
      },
    });
    await f.started.promise;
    await session.reload();
    f.release.resolve();
    await pending;
    assert.equal(disposition, "handled");
    assert.equal(f.requests.length, 1, "Neither original nor translation may reach the main model after reload");
    assert.equal(session.messages.length, 0);
    assert.equal(previews(manager).length, 0, "The old handler must not append into the reloaded runtime");
    assert.deepEqual(f.errors, [], "Invalidated ctx getters must not escape into Pi's fail-open input catch");
    await session.prompt("An independent English prompt after reload.");
    assert.equal(f.requests.length, 2, "Reload leaves the new extension runtime usable");
  },
);

test("real SDK dispose during input cannot fail open through the finally block", options, async (t) => {
  const f = await fixture(t);
  const { session, manager } = await f.create();
  let disposition;
  const pending = session.prompt("请检查等待中的请求。", {
    preflightResult: (value) => {
      disposition = value;
    },
  });
  await f.started.promise;
  session.dispose();
  f.release.resolve();
  await pending;
  assert.equal(disposition, "handled");
  assert.equal(f.requests.length, 1);
  assert.equal(session.messages.length, 0);
  assert.equal(previews(manager).length, 0);
  assert.deepEqual(f.errors, []);
});

test("real SDK runtime replacement cannot save an old translation into the replacement session", options, async (t) => {
  const f = await fixture(t);
  const runtime = await f.createAgentSessionRuntime(async ({ sessionManager }) => f.create(sessionManager), {
    cwd: f.dir,
    agentDir: join(f.dir, "agent"),
    sessionManager: f.SessionManager.create(f.dir, join(f.dir, "sessions")),
  });
  f.runtimes.push(runtime);
  const oldSession = runtime.session;
  let disposition;
  const pending = oldSession.prompt("请检查等待中的请求。", {
    preflightResult: (value) => {
      disposition = value;
    },
  });
  await f.started.promise;
  await runtime.newSession();
  f.release.resolve();
  await pending;
  assert.notEqual(runtime.session, oldSession);
  assert.equal(disposition, "handled");
  assert.equal(f.requests.length, 1);
  assert.equal(previews(runtime.session.sessionManager).length, 0);
  assert.equal(runtime.session.messages.length, 0);
  assert.deepEqual(f.errors, []);
});

test("Pi limitation: SDK abort during input returns idle without cancelling preprocessing", options, async (t) => {
  const f = await fixture(t);
  const { session } = await f.create();
  let settled = false;
  const pending = session.prompt("请检查等待中的请求。").then(() => {
    settled = true;
  });
  await f.started.promise;
  // This is the real public SDK method, not a synthetic ctx.signal.
  await session.abort();
  assert.equal(settled, false);
  assert.equal(session.isIdle, true, "Pi does not include input preprocessing in its operation lifetime");
  f.release.resolve();
  await pending;
  assert.deepEqual(f.inputSignals, [undefined]);
  assert.equal(f.requests.length, 2, "Known host limitation: abort() alone still allows the main request");
  assert.equal(isTranslation(f.requests[1]), false);
  assert.ok(!JSON.stringify(f.requests[1]).includes("请检查"), "The original is still never sent");
  assert.deepEqual(f.errors, []);
});

test(
  "real SDK tree navigation waits for a prompt being translated, which goes out with its original",
  options,
  async (t) => {
    const f = await fixture(t);
    const { session, manager } = await f.create();
    const target = manager.appendCustomEntry("test-target", {});
    manager.appendCustomEntry("test-old-branch", {});
    let disposition;
    const pending = session.prompt("请检查等待中的请求。", {
      preflightResult: (value) => {
        disposition = value;
      },
    });
    await f.started.promise;
    await assert.rejects(
      session.navigateTree(target),
      /Wait for the current response to finish/,
      "Pi holds the branch while input hooks run, so no translation outlives its branch",
    );
    f.release.resolve();
    await pending;
    assert.equal(disposition, "started");
    assert.equal(f.requests.length, 2, "The isolated translation, then the main request in English");
    assert.ok(!JSON.stringify(f.requests[1]).includes("请检查"));
    assert.deepEqual(
      previews(manager).map((entry) => entry.data.status),
      ["translated"],
    );
    await session.navigateTree(target);
    assert.equal(manager.getLeafId(), target);
    assert.deepEqual(f.errors, []);
  },
);

test(
  "real SDK registered cancellation shortcut aborts input translation and blocks the pending main request",
  options,
  async (t) => {
    const f = await fixture(t);
    const { session, manager, cancel } = await f.create();
    let disposition;
    const pending = session.prompt("请检查等待中的请求。", {
      preflightResult: (value) => {
        disposition = value;
      },
    });
    await f.started.promise;
    await cancel();
    await pending;
    await f.disconnected.promise;
    assert.equal(disposition, "handled");
    assert.equal(f.requests.length, 1);
    assert.equal(session.messages.length, 0);
    assert.equal(previews(manager).at(-1).data.status, "cancelled");
    assert.equal(takeExitCode(), 1);
    f.release.resolve();
    await session.prompt("An independent English prompt after cancellation.");
    assert.equal(f.requests.length, 2, "Cancellation must not poison the next prompt");
    assert.deepEqual(f.errors, []);
  },
);

test(
  "real SDK registered cancellation shortcut cancels output translation while retaining the completed answer",
  options,
  async (t) => {
    const f = await fixture(t, { outputEnabled: true });
    const { session, manager, cancel } = await f.create();
    const pending = session.prompt("An English prompt with a completed answer.");
    await f.started.promise;
    assert.equal(session.getLastAssistantText(), "OK");
    await cancel();
    await pending;
    await f.disconnected.promise;
    assert.equal(f.requests.length, 2, "Only the main request and isolated output translator run");
    const entry = manager.getEntries().find((item) => item.customType === "output-translation");
    assert.equal(entry.data.status, "cancelled");
    assert.match(entry.data.error, /Original answer retained/);
    assert.equal(session.getLastAssistantText(), "OK");
    f.release.resolve();
    await session.prompt("An independent English prompt after output cancellation.");
    assert.equal(f.requests.length, 4, "The next output translation remains usable");
    assert.deepEqual(f.errors, []);
  },
);

for (const mode of ["print", "json"])
  test(`real SDK ${mode}: abort waits for completed output instead of cancelling it`, options, async (t) => {
    const f = await fixture(t, { outputEnabled: true, mode });
    const { session, manager } = await f.create();
    const pending = session.prompt("A completed answer before an ordinary abort.");
    await f.started.promise;
    assert.equal(session.getLastAssistantText(), "OK");
    let idle = false;
    const aborted = session.abort().then(() => {
      idle = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(idle, false, "A one-shot host must wait for the display before it can dispose");
    assert.ok(!manager.getEntries().some((entry) => entry.customType === "output-translation"));
    f.release.resolve();
    await Promise.all([pending, aborted]);
    const output = manager.getEntries().filter((entry) => entry.customType === "output-translation");
    assert.deepEqual(
      output.map((entry) => entry.data.status),
      ["translated"],
    );
    assert.equal(output[0].data.translated, "完成的回答。");
    assert.equal(session.getLastAssistantText(), "OK");
    await session.prompt("Continue after the interrupted run.");
    assert.ok(
      f.requests
        .filter((request) => !isOutputTranslation(request))
        .every((request) => !JSON.stringify(request).includes("完成的回答")),
    );
    assert.deepEqual(f.errors, []);
  });

test(
  "real SDK registered cancellation handles simultaneous input and output controllers independently",
  options,
  async (t) => {
    const f = await fixture(t, { outputEnabled: true });
    const { session, manager, cancel } = await f.create();
    const pendingOutput = session.prompt("An English prompt with a completed answer.");
    await f.started.promise;
    const pendingInput = session.steer("请检查等待中的请求。");
    await f.inputStarted.promise;
    await cancel();
    assert.equal(await pendingInput, "handled");
    await pendingOutput;
    assert.equal(takeExitCode(), 1);
    assert.equal(f.requests.length, 3, "Cancelled input never reaches the main model");
    assert.equal(previews(manager).at(-1).data.status, "cancelled");
    assert.equal(
      manager.getEntries().find((item) => item.customType === "output-translation").data.status,
      "cancelled",
    );
    assert.equal(session.getLastAssistantText(), "OK");
    assert.ok(!JSON.stringify(session.messages).includes("请检查"));
    assert.deepEqual(f.errors, []);
  },
);

test(
  "real SDK reload after an interrupted turn cleans up pending output and blocks late translation writes",
  options,
  async (t) => {
    const f = await fixture(t, { outputEnabled: true, mode: "rpc", ui: true });
    const { session, manager } = await f.create();
    const pending = session.prompt("An English prompt with a completed answer.");
    await f.started.promise;
    await assert.rejects(session.reload(), /Wait for the current response to finish/, "Pi reloads only between runs");
    await session.abort();
    await pending;
    await session.reload();
    const snapshot = manager.getEntries().filter((item) => item.customType === "output-translation");
    f.release.resolve();
    await f.disconnected.promise;
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(
      manager.getEntries().filter((item) => item.customType === "output-translation"),
      snapshot,
    );
    assert.ok(!snapshot.some((entry) => entry.data.status === "translated"));
    assert.equal(session.getLastAssistantText(), "OK");
    assert.deepEqual(f.errors, []);
  },
);

test("real SDK dispose cleans up pending output and blocks late translation writes", options, async (t) => {
  const f = await fixture(t, { outputEnabled: true });
  const { session, manager } = await f.create();
  const pending = session.prompt("An English prompt with a completed answer.");
  await f.started.promise;
  session.dispose();
  const snapshot = manager.getEntries().filter((item) => item.customType === "output-translation");
  f.release.resolve();
  await pending;
  assert.deepEqual(
    manager.getEntries().filter((item) => item.customType === "output-translation"),
    snapshot,
  );
  assert.ok(!snapshot.some((entry) => entry.data.status === "translated"));
  assert.equal(session.getLastAssistantText(), "OK");
  assert.deepEqual(f.errors, []);
});
