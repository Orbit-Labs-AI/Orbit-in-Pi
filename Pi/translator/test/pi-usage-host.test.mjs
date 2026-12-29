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
/** The fixture's model costs $2 and $3 for a million tokens, and every reply uses 10 and 3. */
const COST = (10 * 2 + 3 * 3) / 1e6;
const bills = (manager) => manager.getEntries().filter(({ type, kind }) => type === "usage" && kind === "translator");
/** What Pi itself says the session cost, in replies of the fixture's model. */
function repliesOnTheBill(session) {
  const { cost, tokens } = session.getSessionStats();
  assert.equal(tokens.total % 13, 0);
  assert.ok(Math.abs(cost - (tokens.total / 13) * COST) < 1e-12);
  return tokens.total / 13;
}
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
  f.modelRuntime = modelRuntime;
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
  "real Pi: a translation is on Pi's bill once, also after a reload, a move in the tree and a resume",
  options,
  async (t) => {
    const f = await fixture(t, { outputEnabled: true });
    let { session, manager } = await f.create();
    await session.prompt("请检查 `fixture.ts`");
    assert.deepEqual(
      bills(manager).map(({ provider, model, note, usage }) => [provider, model, note, usage.totalTokens]),
      [
        ["usage-fixture", "local", "input", 13],
        ["usage-fixture", "local", "output", 13],
      ],
    );
    assert.equal(repliesOnTheBill(session), 3);
    const firstAnswer = manager.getEntries().find((row) => row.message?.role === "assistant").id;
    await session.reload();
    assert.equal(repliesOnTheBill(session), 3);
    await session.prompt("请检查 `fixture.ts`");
    assert.equal(f.requests.filter(({ direction }) => direction === "input").length, 1, "the cache costs nothing");
    assert.equal(repliesOnTheBill(session), 5);
    await session.navigateTree(firstAnswer);
    assert.equal(repliesOnTheBill(session), 5, "a branch the user left was paid for too");
    const file = manager.getSessionFile();
    session.dispose();
    ({ session, manager } = await f.create(f.SessionManager.open(file)));
    assert.equal(repliesOnTheBill(session), 5);
    await session.prompt("Continue using the original public answer.");
    for (const { direction, request } of f.requests)
      if (direction === "main")
        assert.doesNotMatch(JSON.stringify(request.messages.slice(1)), /请检查|公开测试回答|usage/);
    assert.deepEqual(f.errors, []);
  },
);

test(
  "real Pi: a first prompt that fails is paid for, and its cost is saved with the first message that follows",
  options,
  async (t) => {
    const f = await fixture(t),
      { session, manager } = await f.create();
    f.fail = true;
    await session.prompt("请检查 `first.ts`");
    assert.equal(takeExitCode(), 1);
    assert.equal(session.messages.length, 0);
    assert.equal(repliesOnTheBill(session), 2);
    assert.equal(existsSync(manager.getSessionFile()), false);
    await session.reload();
    assert.equal(repliesOnTheBill(session), 2);
    f.fail = false;
    await session.prompt("English prompt creates the first conversation row.");
    assert.equal(repliesOnTheBill(session), 3);
    assert.equal(bills(f.SessionManager.open(manager.getSessionFile())).length, 2);
    assert.deepEqual(f.errors, []);
  },
);

test("real Pi no-session: a translation is on the bill without a session or cache file", options, async (t) => {
  const f = await fixture(t, { memory: true }),
    { session, manager } = await f.create();
  await session.prompt("请检查 `memory.ts`");
  await session.reload();
  await session.prompt("请检查 `memory.ts`");
  assert.equal(repliesOnTheBill(session), 3, "one translation, two answers");
  assert.equal(manager.getSessionFile(), undefined);
  assert.equal(existsSync(join(f.dir, "history")), false);
  assert.equal(existsSync(join(f.dir, "sessions")), false);
  assert.deepEqual(f.errors, []);
});

// Pi holds the branch while input hooks run, so tree navigation waits for the attempt.
for (const boundary of ["reload", "replacement"])
  test(
    `real Pi ${boundary}: a request that is cut off stays on its session's bill and writes nothing else`,
    options,
    async (t) => {
      const f = await fixture(t),
        asked = Promise.withResolvers();
      const { createAssistantMessageEventStream } = await import("@earendil-works/pi-ai");
      // Its last word, with what the question has cost, comes only after it was cancelled.
      f.modelRuntime.registerProvider("cut-off-fixture", {
        baseUrl: "http://127.0.0.1:9",
        api: "cut-off-fixture",
        apiKey: "local-test-only",
        models: [
          {
            id: "slow",
            name: "Slow",
            reasoning: false,
            input: ["text"],
            cost: { input: 2, output: 3, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 128000,
            maxTokens: 4096,
          },
        ],
        streamSimple: ({ api, provider, id: model }, _context, { signal }) => {
          const stream = createAssistantMessageEventStream();
          const cost = { input: 2e-5, output: 9e-6, cacheRead: 0, cacheWrite: 0, total: COST };
          const usage = { input: 10, output: 3, cacheRead: 0, cacheWrite: 0, totalTokens: 13, cost };
          const error = {
            role: "assistant",
            content: [],
            api,
            provider,
            model,
            usage,
            stopReason: "aborted",
            timestamp: 0,
          };
          signal.addEventListener("abort", () =>
            setTimeout(() => stream.push({ type: "error", reason: "aborted", error }), 20),
          );
          asked.resolve();
          return stream;
        },
      });
      writeFileSync(process.env.TRANSLATOR_CONFIG, JSON.stringify({ provider: "cut-off-fixture", model: "slow" }));
      const runtime = await f.createAgentSessionRuntime(async ({ sessionManager }) => f.create(sessionManager), {
        cwd: f.dir,
        agentDir: join(f.dir, "agent"),
        sessionManager: f.SessionManager.create(f.dir, join(f.dir, "sessions")),
      });
      f.runtimes.push(runtime);
      const { session } = runtime,
        manager = session.sessionManager;
      await session.prompt("Seed a conversation without input translation.");
      const target = manager.getLeafId();
      await session.prompt("A second fixture turn.");
      const pending = session.prompt("请检查 `late.ts`");
      await asked.promise;
      await assert.rejects(session.navigateTree(target), /Wait for the current response to finish/);
      if (boundary === "reload") await session.reload();
      else await runtime.newSession();
      await pending;
      assert.deepEqual(
        bills(manager).map(({ provider, note }) => [provider, note]),
        [["cut-off-fixture", "input"]],
      );
      if (boundary === "replacement") assert.deepEqual(bills(runtime.session.sessionManager), []);
      assert.equal(manager.getEntries().filter(({ type }) => type === "custom").length, 0);
      assert.equal(f.requests.length, 2);
      assert.deepEqual(f.errors, []);
    },
  );
