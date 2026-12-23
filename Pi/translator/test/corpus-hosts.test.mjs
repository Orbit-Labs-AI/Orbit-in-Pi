import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { applyPlan, buildPlan } from "../scripts/install.mjs";
import { INPUT_CASES } from "./fixtures/hard-prompts.mjs";
import { referenceTranslator } from "./fixtures/reference-translator.mjs";

// The hardest corpus prompts through the REAL hosts: the Pi SDK and the claude
// CLI, each against a local fake provider that answers translation requests
// with the corpus references. No paid model is ever called.
const SAMPLE = [
  "screenshot-url-glued",
  "inline-code-with-chinese",
  "fence-with-chinese-comments",
  "inline-math",
  "quoted-path-and-home-path",
  "json-values",
  "reference-links",
  "fake-placeholder-injection",
  "two-fences-in-order",
  "emoji-symbols-mention",
  "chinese-filenames-spaced",
  "windows-paths-with-han",
].map((id) => INPUT_CASES.find((item) => item.id === id));
const RESIDUAL = INPUT_CASES.find((item) => item.id === "ui-strings-kept");
const toEnglish = referenceTranslator(INPUT_CASES, "english");
// A finished reply with residual Chinese is accepted without a semantic recheck.
const translatorReply = (source) => {
  const reference = toEnglish(source);
  return reference === RESIDUAL.english ? `请注意 ${reference}` : reference;
};
const expected = (item) => (item === RESIDUAL ? `请注意 ${item.english}` : item.english);
const messageText = (message) =>
  typeof message.content === "string"
    ? message.content
    : message.content
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n");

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
    /* Pi not installed: the test reports a skip. */
  }
}

test(
  "real Pi: hard corpus prompts reach the main model as the reference English",
  {
    skip: !sdkPath && "Pi SDK not installed; set PI_SDK_PATH to run",
    timeout: 60000,
  },
  async () => {
    const { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } = await import(
      pathToFileURL(sdkPath).href
    );
    const dir = mkdtempSync(join(tmpdir(), "translator-corpus-pi-"));
    const previous = { config: process.env.TRANSLATOR_CONFIG, disable: process.env.TRANSLATOR_DISABLE };
    process.env.TRANSLATOR_CONFIG = join(dir, "translate.json");
    delete process.env.TRANSLATOR_DISABLE;
    writeFileSync(
      process.env.TRANSLATOR_CONFIG,
      JSON.stringify({ timeoutMs: 5000, cacheEnabled: false, appendLanguageInstruction: false }),
    );
    const mains = [],
      translations = [];
    const server = createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      const request = JSON.parse(body);
      const system = JSON.stringify(request.messages[0]);
      const source = messageText(request.messages.at(-1));
      const translating = system.includes("prompt translator");
      (translating ? translations : mains).push(source);
      const text = translating ? translatorReply(source) : "OK";
      const chunk = (delta, finish_reason) =>
        JSON.stringify({
          id: "corpus",
          object: "chat.completion.chunk",
          created: 1,
          model: "test",
          choices: [{ index: 0, delta, finish_reason }],
        });
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(
        `data: ${chunk({ role: "assistant", content: text }, null)}\n\ndata: ${chunk({}, "stop")}\n\ndata: [DONE]\n\n`,
      );
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    let session;
    try {
      const agentDir = join(dir, "pi agent");
      applyPlan(
        buildPlan(["pi"], {
          home: dir,
          piDir: agentDir,
          env: { TRANSLATOR_CONFIG: process.env.TRANSLATOR_CONFIG },
          sourceRoot: fileURLToPath(new URL("..", import.meta.url)),
        }),
      );
      const installed = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"));
      const settings = SettingsManager.inMemory({
        ...installed,
        retry: { enabled: false },
        compaction: { enabled: false },
      });
      const loader = new DefaultResourceLoader({
        cwd: dir,
        agentDir,
        settingsManager: settings,
        noExtensions: false,
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        noContextFiles: true,
      });
      const runtime = await ModelRuntime.create({
        authPath: join(dir, "auth.json"),
        modelsPath: null,
        modelsStorePath: join(dir, "models-store.json"),
        allowModelNetwork: false,
        refreshOnCreate: false,
      });
      runtime.registerProvider("corpus", {
        baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
        api: "openai-completions",
        apiKey: "local-test-only",
        models: [
          {
            id: "test",
            name: "Local fixture",
            reasoning: false,
            input: ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 128000,
            maxTokens: 4096,
          },
        ],
      });
      await loader.reload();
      assert.deepEqual(loader.getExtensions().errors, []);
      ({ session } = await createAgentSession({
        cwd: dir,
        agentDir,
        modelRuntime: runtime,
        model: runtime.getModel("corpus", "test"),
        noTools: "all",
        resourceLoader: loader,
        sessionManager: SessionManager.inMemory(dir),
        settingsManager: settings,
      }));
      await session.bindExtensions({ mode: "print", onError: (error) => assert.fail(error.message) });
      for (const item of [...SAMPLE, RESIDUAL]) {
        const before = translations.length;
        await session.prompt(item.source);
        assert.equal(mains.at(-1), expected(item), item.id);
        assert.equal(translations.length - before, 1, `${item.id}: exactly one translation call`);
        for (const value of item.literals)
          assert.ok(
            translations.slice(before).every((sent) => !sent.includes(value)),
            `${item.id}: ${value} stays masked`,
          );
      }
      assert.equal(mains.length, SAMPLE.length + 1, "Every prompt reached the main model exactly once");
    } finally {
      session?.dispose();
      server.close();
      if (previous.config === undefined) delete process.env.TRANSLATOR_CONFIG;
      else process.env.TRANSLATOR_CONFIG = previous.config;
      if (previous.disable !== undefined) process.env.TRANSLATOR_DISABLE = previous.disable;
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

const claude = spawnSync("claude", ["--version"], { encoding: "utf8" });
test(
  "real Claude Code: hard corpus prompts reach the main model as the reference English",
  {
    skip: claude.status !== 0 && "Claude Code not installed",
    timeout: 180000,
  },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "translator-corpus-claude-"));
    const mains = [],
      translations = [];
    const server = createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      if (!req.url.includes("/messages") || req.url.includes("count_tokens")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ input_tokens: 20 }));
      }
      const input = JSON.parse(body);
      const system = JSON.stringify(input.system);
      const translating = system.includes("prompt translator");
      // Claude Code puts system reminders before the prompt as separate text blocks.
      const last = input.messages.at(-1);
      const source =
        translating || typeof last.content === "string"
          ? messageText(last)
          : last.content.filter((part) => part.type === "text").at(-1).text;
      (translating ? translations : mains).push(source);
      const text = translating
        ? `${translatorReply(source)}\n${system.match(/__TRANSLATION_END_[a-f0-9]{32}__/u)[0]}`
        : "OK";
      const usage = { input_tokens: 20, output_tokens: 4, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
      const message = {
        id: `msg_${randomUUID()}`,
        type: "message",
        role: "assistant",
        model: input.model,
        content: [{ type: "text", text }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage,
      };
      if (!input.stream) {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify(message));
      }
      const events = [
        { type: "message_start", message: { ...message, content: [], stop_reason: null } },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage },
        { type: "message_stop" },
      ];
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""));
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const configPath = join(dir, "translate.json");
      writeFileSync(
        configPath,
        JSON.stringify({ timeoutMs: 5000, cacheEnabled: false, appendLanguageInstruction: false }),
      );
      // Test this checkout through the same stable link the installer creates.
      mkdirSync(join(dir, ".agents", "hooks"), { recursive: true });
      symlinkSync(fileURLToPath(new URL("..", import.meta.url)), join(dir, ".agents", "hooks", "translator"), "dir");
      const env = {
        ...process.env,
        HOME: dir,
        CLAUDE_CONFIG_DIR: join(dir, "claude"),
        ANTHROPIC_API_KEY: "offline-fixture-only",
        ANTHROPIC_AUTH_TOKEN: "",
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        DISABLE_TELEMETRY: "1",
        DISABLE_ERROR_REPORTING: "1",
        CLAUDE_CODE_USE_BEDROCK: "0",
        CLAUDE_CODE_USE_VERTEX: "0",
        CLAUDE_CODE_USE_FOUNDRY: "0",
        TRANSLATOR_CONFIG: configPath,
        TRANSLATOR_PI: "/no-pi-on-this-machine",
        TRANSLATOR_DISABLE: "0",
        TRANSLATOR_NO_PERSIST: "0",
        CLAUDE_CODE_PLUGIN_DIRS: "",
      };
      const plugin = fileURLToPath(new URL("../claude-code", import.meta.url));
      const run = (prompt) =>
        new Promise((resolve, reject) => {
          const child = spawn(
            "claude",
            [
              "-p",
              prompt,
              "--plugin-dir",
              plugin,
              "--setting-sources",
              "",
              "--strict-mcp-config",
              "--mcp-config",
              '{"mcpServers":{}}',
              "--tools",
              "",
              "--system-prompt",
              "You are the offline test fixture.",
              "--model",
              "claude-sonnet-4-6",
              "--output-format",
              "json",
              "--session-id",
              randomUUID(),
            ],
            { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"], timeout: 30000, killSignal: "SIGKILL" },
          );
          let out = "",
            err = "";
          child.stdout.on("data", (b) => {
            out += b;
          });
          child.stderr.on("data", (b) => {
            err += b;
          });
          child.on("error", reject);
          child.on("close", (code) =>
            code === 0 ? resolve(out) : reject(new Error(`Claude exited ${code}: ${err}\n${out}`)),
          );
        });
      for (const item of [...SAMPLE, RESIDUAL]) {
        const before = translations.length;
        await run(item.source);
        assert.equal(mains.at(-1), expected(item), item.id);
        assert.equal(translations.length - before, 1, `${item.id}: exactly one translation call`);
        for (const value of item.literals)
          assert.ok(
            translations.slice(before).every((sent) => !sent.includes(value)),
            `${item.id}: ${value} stays masked`,
          );
      }
      assert.equal(mains.length, SAMPLE.length + 1, "Every prompt reached the main model exactly once");
    } finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
