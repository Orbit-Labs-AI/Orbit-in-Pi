import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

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
    /* Missing hosts explicitly skip. */
  }
}
const options = {
  skip: !sdkPath || !existsSync(sdkPath) ? "Pi SDK not installed; set PI_SDK_PATH" : false,
  timeout: 20000,
};
const records = (path) => readFileSync(path, "utf8").split("\n").filter(Boolean).map(JSON.parse);
const cards = (manager) => manager.getEntries().filter((entry) => entry.customType === "prompt-translation");
const textOf = (message) =>
  typeof message.content === "string"
    ? message.content
    : message.content
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("");

// Real SDK queues + a real tool boundary; only the model's HTTP responses are
// fixtures. No personal configuration, credentials, paid calls or host patches.
async function fixture(t, { secondTool = false } = {}) {
  const sdk = await import(pathToFileURL(sdkPath).href);
  const dir = mkdtempSync(join(tmpdir(), "translator-queue-"));
  const saved = Object.fromEntries(
    ["TRANSLATOR_CONFIG", "TRANSLATOR_DISABLE", "TRANSLATOR_PI_BYPASS"].map((key) => [key, process.env[key]]),
  );
  process.env.TRANSLATOR_CONFIG = join(dir, "translation.json");
  delete process.env.TRANSLATOR_DISABLE;
  delete process.env.TRANSLATOR_PI_BYPASS;
  writeFileSync(process.env.TRANSLATOR_CONFIG, JSON.stringify({ timeoutMs: 5000, outputEnabled: false }));
  const toolStarted = Promise.withResolvers(),
    releaseTool = Promise.withResolvers();
  const secondStarted = Promise.withResolvers(),
    releaseSecond = Promise.withResolvers();
  const requests = [],
    errors = [],
    timeline = [];
  let mainCalls = 0,
    toolCalls = 0,
    session;
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const request = JSON.parse(body);
    requests.push(request);
    const translation = JSON.stringify(request.messages[0]).includes("prompt translator");
    if (!translation) mainCalls++;
    // With `secondTool`, the turn runs a second delayed tool after the first.
    const tool = !translation && (mainCalls === 1 || (secondTool && mainCalls === 2));
    const delta = tool
      ? {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: `delayed-tool-${mainCalls}`,
              type: "function",
              function: { name: "wait_fixture", arguments: "{}" },
            },
          ],
        }
      : { role: "assistant", content: translation ? "Please check the queued request." : "OK" };
    const chunk = (delta, finish_reason) =>
      JSON.stringify({
        id: "queue-fixture",
        object: "chat.completion.chunk",
        created: 1,
        model: "local",
        choices: [{ index: 0, delta, finish_reason }],
      });
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end(`data: ${chunk(delta, null)}\n\ndata: ${chunk({}, tool ? "tool_calls" : "stop")}\n\ndata: [DONE]\n\n`);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    releaseTool.resolve();
    releaseSecond.resolve();
    await session?.abort();
    session?.dispose();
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
    modelsStorePath: join(dir, "models.json"),
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
  modelRuntime.registerProvider("queue-fixture", {
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    api: "openai-completions",
    apiKey: "local-fixture",
    models: [
      {
        id: "local",
        name: "Queue fixture",
        reasoning: false,
        input: ["text", "image"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128000,
        maxTokens: 1024,
      },
    ],
  });
  const settingsManager = sdk.SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } });
  const resourceLoader = new sdk.DefaultResourceLoader({
    cwd: dir,
    agentDir: join(dir, "agent"),
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    systemPrompt: "Offline queue test",
    appendSystemPromptOverride: () => [],
    additionalExtensionPaths: [fileURLToPath(new URL("../pi/index.ts", import.meta.url))],
    extensionFactories: [
      (pi) => {
        pi.registerTool({
          name: "wait_fixture",
          label: "Wait",
          description: "Wait for the offline test barrier",
          parameters: { type: "object", properties: {}, required: [] },
          execute: async () => {
            if (++toolCalls === 1) {
              toolStarted.resolve();
              await releaseTool.promise;
            } else {
              secondStarted.resolve();
              await releaseSecond.promise;
            }
            return { content: [{ type: "text", text: "Fixture tool completed." }], details: undefined };
          },
        });
      },
    ],
  });
  await resourceLoader.reload();
  assert.deepEqual(resourceLoader.getExtensions().errors, []);
  const manager = sdk.SessionManager.create(dir, join(dir, "sessions"));
  ({ session } = await sdk.createAgentSession({
    cwd: dir,
    agentDir: join(dir, "agent"),
    modelRuntime,
    model: modelRuntime.getModel("queue-fixture", "local"),
    thinkingLevel: "off",
    tools: ["wait_fixture"],
    settingsManager,
    sessionManager: manager,
    resourceLoader,
  }));
  await session.bindExtensions({ mode: "print", onError: (error) => errors.push(error) });
  session.subscribe((event) => {
    if (event.type === "message_start") timeline.push({ kind: event.message.role, message: event.message });
    if (event.type === "entry_appended" && event.entry.customType === "prompt-translation")
      timeline.push({ kind: "card", entry: event.entry });
  });
  assert.deepEqual(session.getActiveToolNames(), ["wait_fixture"]);
  const running = session.prompt("Run the delayed fixture tool.");
  await Promise.race([
    toolStarted.promise,
    running.then(() => {
      assert.ok(toolCalls, `Tool never started: ${JSON.stringify(session.messages)}`);
    }),
  ]);
  const journal = join(dirname(manager.getSessionFile()), "prompt-translations", basename(manager.getSessionFile()));
  return {
    session,
    manager,
    requests,
    errors,
    timeline,
    journal,
    dir,
    running,
    releaseTool,
    secondStarted,
    releaseSecond,
  };
}

for (const behavior of ["steer", "followUp"])
  test(
    `real Pi ${behavior}: no original while a tool keeps the translated prompt queued; one card after each delivered user row`,
    options,
    async (t) => {
      const f = await fixture(t);
      const original = "请检查排队的请求。";
      // Pi delivers the first image and stands its note "[Image omitted: ...]" in for
      // the second, which it cannot decode: the card still finds its row.
      const images = [
        {
          type: "image",
          mimeType: "image/png",
          data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
        },
        {
          type: "image",
          mimeType: "image/png",
          data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/wtcAAAAASUVORK5CYII=",
        },
      ];
      assert.equal(await f.session[behavior](original, images), "queued");
      assert.equal(await f.session[behavior](original, images), "queued");
      assert.equal(
        cards(f.manager).length,
        0,
        "Translation completion and cache reuse cannot publish successful entries",
      );
      assert.ok(!f.timeline.some((event) => event.kind === "card"));
      assert.equal(
        records(f.journal).filter((entry) => entry.status === "translated").length,
        2,
        "Write-ahead outcomes precede submission",
      );
      assert.equal(records(join(f.dir, "history/input.jsonl")).length, 1, "Cache is durable while queued");
      assert.equal(
        f.requests.length,
        2,
        "One main request and exactly one isolated completion, including the duplicate cache hit",
      );
      const queued = behavior === "steer" ? f.session.getSteeringMessages() : f.session.getFollowUpMessages();
      assert.deepEqual(queued, ["Please check the queued request.", "Please check the queued request."]);
      f.releaseTool.resolve();
      await f.running;
      assert.equal(cards(f.manager).length, 2);
      for (const card of cards(f.manager)) {
        const index = f.timeline.findIndex((event) => event.entry?.id === card.id);
        assert.equal(f.timeline[index - 1].kind, "user", "The card follows its user row, before any later message");
        const row = f.manager.getEntry(card.data.userMessageId);
        assert.equal(row.message, f.timeline[index - 1].message);
        assert.deepEqual(
          row.message.content.filter((part) => part.type === "image"),
          images.slice(0, 1),
          "Pi normalizes queued images at delivery as it does an idle prompt's",
        );
        assert.match(textOf(row.message), /^Please check the queued request\.\n\n\[Image omitted: [^\n]*\]$/u);
        assert.equal(card.data.imageCount, 2);
        assert.equal(card.parentId, row.id, "Persistent history has the same user-then-original order");
        assert.equal(card.data.original, original);
      }
      assert.equal(new Set(cards(f.manager).map((entry) => entry.data.requestId)).size, 2);
      assert.ok(!JSON.stringify(f.session.messages).includes(original));
      const translatedUsers = f.session.messages.filter(
        (message) => message.role === "user" && textOf(message).startsWith("Please check the queued request.\n\n"),
      );
      assert.equal(translatedUsers.length, 2, "Display code neither duplicates a message nor triggers a turn");
      const after = cards(f.manager).length;
      await f.session.reload();
      await f.session.prompt("Continue in English after reload.");
      assert.equal(cards(f.manager).length, after, "Reload does not replay old originals");
      assert.deepEqual(f.errors, []);
    },
  );

// A steer delivered between two long tool calls gets its card when its row is
// delivered, while the second tool still runs, as Claude Code draws the original
// of a prompt folded into a long turn.
test(
  "real Pi steer into a long task: the card follows its delivered row while the next tool still runs",
  options,
  async (t) => {
    const f = await fixture(t, { secondTool: true });
    const original = "请检查排队的请求。";
    assert.equal(await f.session.steer(original), "queued");
    assert.equal(cards(f.manager).length, 0);
    f.releaseTool.resolve();
    await f.secondStarted.promise;
    assert.equal(cards(f.manager).length, 1, "Published before the long task ends");
    const [card] = cards(f.manager);
    assert.equal(card.data.original, original);
    const row = f.manager.getEntry(card.data.userMessageId);
    assert.equal(textOf(row.message), "Please check the queued request.");
    assert.equal(card.parentId, row.id);
    f.releaseSecond.resolve();
    await f.running;
    assert.equal(cards(f.manager).length, 1, "One card, not drawn again when the task ends");
    assert.deepEqual(f.errors, []);
  },
);

// Pi refuses a reload while the run that holds the queue streams, so clearing the
// queue is the one way a translated prompt leaves it undelivered.
test("real Pi queued success discard: no stale original is attached to later identical English", options, async (t) => {
  const f = await fixture(t);
  assert.equal(await f.session.steer("请丢弃这条请求。"), "queued");
  assert.equal(cards(f.manager).length, 0);
  f.session.clearQueue();
  await assert.rejects(f.session.reload(), /Wait for the current response to finish/);
  assert.equal(cards(f.manager).length, 0);
  f.releaseTool.resolve();
  await f.running;
  await f.session.prompt("Please check the queued request.", { source: "extension" });
  assert.equal(cards(f.manager).length, 0, "Undelivered originals stay journal/cache-only");
  assert.deepEqual(f.errors, []);
});

test(
  "real Pi steering may overtake follow-up: different originals with the same submitted text never get guessed cards",
  options,
  async (t) => {
    const f = await fixture(t);
    await f.session.followUp("请检查后续请求。甲");
    await f.session.steer("请检查引导请求。乙");
    assert.equal(cards(f.manager).length, 0);
    f.releaseTool.resolve();
    await f.running;
    assert.equal(cards(f.manager).length, 0, "Pi exposes no input-to-queue ID; ambiguous originals are omitted");
    assert.equal(records(f.journal).filter((entry) => entry.status === "translated").length, 2);
    assert.deepEqual(f.errors, []);
  },
);
