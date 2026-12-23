import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createUsageAccounting, usageReceipts, USAGE_ENTRY_TYPE } from "../pi/usage.mjs";

let sdkPath = process.env.PI_SDK_PATH;
if (!sdkPath) {
  try {
    const root = join(homedir(), ".pi/agent/install");
    sdkPath = join(
      root,
      "releases",
      readFileSync(join(root, "current-version"), "utf8").trim(),
      "node_modules/@earendil-works/pi-coding-agent/dist/index.js",
    );
  } catch {
    /* Host-dependent tests explicitly skip without Pi. */
  }
}
const options = {
  skip: !sdkPath || !existsSync(sdkPath) ? "Pi SDK not installed; set PI_SDK_PATH" : false,
  timeout: 30000,
};
const entry = fileURLToPath(new URL("../pi/index.ts", import.meta.url));
const receipts = (manager) => usageReceipts(manager.getEntries());
const summary = (manager) => createUsageAccounting({}).summary({ sessionManager: manager });
const textOf = (row) =>
  typeof row.content === "string"
    ? row.content
    : (row.content ?? [])
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n");

async function fixture(t, { outputEnabled = false, memory = false } = {}) {
  const sdk = await import(pathToFileURL(sdkPath).href),
    dir = mkdtempSync(join(tmpdir(), "translator-usage-host-"));
  const saved = Object.fromEntries(
    ["TRANSLATOR_CONFIG", "TRANSLATOR_DISABLE", "TRANSLATOR_PI_BYPASS"].map((key) => [key, process.env[key]]),
  );
  process.env.TRANSLATOR_CONFIG = join(dir, "translator.json");
  process.env.TRANSLATOR_DISABLE = "0";
  process.env.TRANSLATOR_PI_BYPASS = "0";
  writeFileSync(process.env.TRANSLATOR_CONFIG, JSON.stringify({ outputEnabled, cacheEnabled: true, timeoutMs: 10000 }));
  const f = {
    ...sdk,
    dir,
    sessions: [],
    runtimes: [],
    requests: [],
    errors: [],
    fail: false,
    hold: undefined,
    started: Promise.withResolvers(),
  };
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const request = JSON.parse(body),
      system = JSON.stringify(request.messages[0]);
    const direction = system.includes("prompt translator")
      ? "input"
      : system.includes("response translator")
        ? "output"
        : "main";
    f.requests.push({ direction, request });
    if (direction === "input" && f.hold) {
      f.started.resolve();
      await f.hold.promise;
    }
    if (res.destroyed) return;
    const text =
      direction === "main"
        ? "Public fixture answer."
        : direction === "input"
          ? textOf(request.messages.at(-1)).replaceAll("请检查", "Please inspect")
          : "公开测试回答。";
    const chunk = (delta, finish_reason) =>
      JSON.stringify({
        id: "fixture",
        object: "chat.completion.chunk",
        created: 1,
        model: "local",
        choices: [{ index: 0, delta, finish_reason }],
      });
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end(
      `data: ${chunk({ role: "assistant", content: text }, null)}\n\ndata: ${chunk({}, f.fail && direction === "input" ? "length" : "stop")}\n\ndata: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 } })}\n\ndata: [DONE]\n\n`,
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    f.hold?.resolve();
    for (const runtime of f.runtimes) await runtime.dispose();
    for (const session of f.sessions) session.dispose();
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
  modelRuntime.registerProvider("usage-fixture", {
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    api: "openai-completions",
    apiKey: "local-test-only",
    models: [
      {
        id: "local",
        name: "Offline usage",
        reasoning: false,
        input: ["text"],
        cost: { input: 2, output: 3, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128000,
        maxTokens: 4096,
      },
    ],
  });
  f.create = async (
    manager = memory ? sdk.SessionManager.inMemory(dir) : sdk.SessionManager.create(dir, join(dir, "sessions")),
  ) => {
    const settingsManager = sdk.SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } });
    const services = await sdk.createAgentSessionServices({
      cwd: dir,
      agentDir: join(dir, "agent"),
      modelRuntime,
      settingsManager,
      resourceLoaderOptions: {
        noExtensions: true,
        additionalExtensionPaths: [entry],
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        noContextFiles: true,
        systemPrompt: "Local usage fixture",
        appendSystemPromptOverride: () => [],
        extensionFactories: [
          (pi) =>
            pi.on("session_start", (_event, ctx) => {
              f.context = ctx;
            }),
        ],
      },
    });
    assert.deepEqual(services.resourceLoader.getExtensions().errors, []);
    const result = await sdk.createAgentSessionFromServices({
      services,
      sessionManager: manager,
      model: modelRuntime.getModel("usage-fixture", "local"),
      thinkingLevel: "off",
      noTools: "all",
    });
    f.sessions.push(result.session);
    await result.session.bindExtensions({ mode: "print", onError: (error) => f.errors.push(error) });
    return { ...result, manager, services, diagnostics: services.diagnostics };
  };
  return f;
}

test(
  "real Pi: auxiliary receipts survive reload/resume/cache/tree but never alter native totals or context",
  options,
  async (t) => {
    const f = await fixture(t, { outputEnabled: true });
    let { session, manager } = await f.create();
    // ReadonlySessionManager is a type-level API contract, not a runtime sandbox.
    // Do not use write methods even if the underlying object happens to expose them.
    assert.doesNotMatch(
      readFileSync(new URL("../pi/usage.mjs", import.meta.url), "utf8"),
      /appendUsage|appendCustomEntry|writeFile|appendFile/,
    );
    await session.prompt("请检查 `fixture.ts`");
    assert.deepEqual(
      receipts(manager).map((row) => [row.direction, row.usage.totalTokens]),
      [
        ["input", 13],
        ["output", 13],
      ],
    );
    const stats = session.getSessionStats();
    assert.equal(stats.tokens.total, 13, "Native totals include only the main assistant");
    assert.ok(Math.abs(stats.cost - 0.000029) < 1e-12);
    assert.equal(manager.getEntries().filter((row) => row.type === "usage").length, 0);
    const firstAssistant = manager
      .getEntries()
      .find((row) => row.type === "message" && row.message.role === "assistant").id;
    await session.reload();
    assert.equal(receipts(manager).length, 2);
    await session.prompt("请检查 `fixture.ts`");
    assert.equal(f.requests.filter((r) => r.direction === "input").length, 1, "Cache reuse has no attempt");
    assert.equal(receipts(manager).length, 3);
    await session.navigateTree(firstAssistant);
    assert.ok(manager.getBranch().filter((row) => row.customType === USAGE_ENTRY_TYPE).length < 3);
    assert.match(summary(manager), /output: 2 attempts · 26 reported tokens/);
    const file = manager.getSessionFile();
    session.dispose();
    ({ session, manager } = await f.create(f.SessionManager.open(file)));
    assert.equal(receipts(manager).length, 3);
    assert.equal(
      session.getSessionStats().tokens.total,
      26,
      "Native accounting is whole-session too, but excludes Translator",
    );
    await session.prompt("Continue using the original public answer.");
    for (const { direction, request } of f.requests)
      if (direction === "main") {
        assert.ok(!/请检查|公开测试回答|orbit.translator.usage|nativeAccounting/.test(JSON.stringify(request)));
      }
    const stored = readFileSync(file, "utf8")
      .trim()
      .split("\n")
      .map(JSON.parse)
      .filter((row) => row.customType === USAGE_ENTRY_TYPE);
    assert.equal(stored.length, 4);
    assert.ok(stored.every((row) => row.type === "custom" && row.data.nativeAccounting === false));
    assert.deepEqual(f.errors, []);
  },
);

test(
  "real Pi: failed first input receipts are memory-only until a conversation row flushes, without a usage sidecar",
  options,
  async (t) => {
    const f = await fixture(t),
      { session, manager } = await f.create();
    f.fail = true;
    await session.prompt("请检查 `first.ts`");
    assert.equal(session.messages.length, 0);
    assert.deepEqual(
      receipts(manager).map((r) => [r.status, r.usage.totalTokens]),
      [
        ["incomplete", 13],
        ["incomplete", 13],
      ],
    );
    assert.equal(existsSync(manager.getSessionFile()), false, "appendEntry does not force first-input durability");
    assert.match(summary(manager), /before the first conversation message/);
    await session.reload();
    assert.equal(receipts(manager).length, 2, "In-process reload retains the manager's buffered entries");
    assert.equal(existsSync(manager.getSessionFile()), false);
    f.fail = false;
    await session.prompt("English prompt creates the first conversation row.");
    const file = manager.getSessionFile();
    assert.equal(existsSync(file), true);
    assert.equal(receipts(f.SessionManager.open(file)).length, 2);
    assert.equal(session.getSessionStats().tokens.total, 13);
    assert.deepEqual(f.errors, []);
  },
);

test("real Pi no-session: receipts reload in memory without session/cache files", options, async (t) => {
  const f = await fixture(t, { memory: true }),
    { session, manager } = await f.create();
  await session.prompt("请检查 `memory.ts`");
  await session.reload();
  await session.prompt("请检查 `memory.ts`");
  assert.equal(receipts(manager).length, 1);
  assert.equal(manager.getSessionFile(), undefined);
  assert.equal(existsSync(join(f.dir, "history")), false);
  assert.equal(existsSync(join(f.dir, "sessions")), false);
  assert.deepEqual(f.errors, []);
});

// Pi holds the branch while input hooks run, so tree navigation waits for the attempt.
for (const boundary of ["reload", "replacement"])
  test(`real Pi ${boundary}: pending attempts seal once under their original owner`, options, async (t) => {
    const f = await fixture(t);
    const runtime = await f.createAgentSessionRuntime(async ({ sessionManager }) => f.create(sessionManager), {
      cwd: f.dir,
      agentDir: join(f.dir, "agent"),
      sessionManager: f.SessionManager.create(f.dir, join(f.dir, "sessions")),
    });
    f.runtimes.push(runtime);
    const session = runtime.session,
      manager = session.sessionManager;
    await session.prompt("Seed a conversation without input translation.");
    const target = manager.getLeafId();
    await session.prompt("A second fixture turn.");
    const leaf = manager.getLeafId();
    f.hold = Promise.withResolvers();
    const pending = session.prompt("请检查 `late.ts`");
    await f.started.promise;
    await assert.rejects(session.navigateTree(target), /Wait for the current response to finish/);
    if (boundary === "reload") await session.reload();
    else await runtime.newSession();
    f.hold.resolve();
    await pending;
    assert.deepEqual(
      receipts(manager).map((row) => [row.status, row.usage]),
      [["interrupted", null]],
    );
    assert.equal(manager.getEntries().find((row) => row.customType === USAGE_ENTRY_TYPE).parentId, leaf);
    assert.equal(receipts(f.SessionManager.open(manager.getSessionFile())).length, 1);
    if (boundary === "replacement") assert.equal(receipts(runtime.session.sessionManager).length, 0);
    assert.equal(f.requests.filter((r) => r.direction === "main").length, 2);
    assert.deepEqual(f.errors, []);
  });
