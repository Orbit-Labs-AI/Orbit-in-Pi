import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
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
    /* Missing hosts must be reported as skipped. */
  }
}
const entry = fileURLToPath(new URL("../pi/index.ts", import.meta.url));
const textOf = (row) =>
  typeof row.content === "string"
    ? row.content
    : (row.content ?? [])
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n");
for (const failure of ["http400", "http503", "empty", "truncated", "transport", "deadline"])
  test(
    `real Pi SDK: ${failure} recovers once in both directions without display in context`,
    {
      skip: !sdkPath || !existsSync(sdkPath) ? "Pi SDK not installed; set PI_SDK_PATH" : false,
      timeout: 20000,
    },
    async (t) => {
      const { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } = await import(
        pathToFileURL(sdkPath).href
      );
      const dir = mkdtempSync(join(tmpdir(), "translator-pi-retry-")),
        configPath = join(dir, "translator.json");
      const saved = Object.fromEntries(
        ["TRANSLATOR_CONFIG", "TRANSLATOR_DISABLE", "TRANSLATOR_PI_BYPASS"].map((key) => [key, process.env[key]]),
      );
      process.env.TRANSLATOR_CONFIG = configPath;
      process.env.TRANSLATOR_DISABLE = "0";
      process.env.TRANSLATOR_PI_BYPASS = "0";
      writeFileSync(
        configPath,
        JSON.stringify({ outputEnabled: true, cacheEnabled: false, timeoutMs: failure === "deadline" ? 200 : 3000 }),
      );
      const requests = [],
        errors = [],
        counts = { input: 0, output: 0, main: 0 };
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
        requests.push({ direction, request });
        const first = ++counts[direction] === 1 && direction !== "main";
        if (first && failure.startsWith("http")) {
          res.writeHead(Number(failure.slice(4)), { "Content-Type": "application/json" });
          return res.end(JSON.stringify({ error: { message: "Synthetic response failure", type: "fixture_error" } }));
        }
        if (first && failure === "transport") return req.socket.destroy();
        if (first && failure === "deadline") await new Promise((resolve) => setTimeout(resolve, 500));
        if (res.destroyed) return;
        const source = textOf(request.messages.at(-1));
        const text =
          first && failure === "empty"
            ? ""
            : direction === "input"
              ? source.replace("请检查", "Please inspect")
              : direction === "output"
                ? source.replace("Completed fixture answer.", "已完成测试回答。")
                : "Completed fixture answer.";
        const chunk = (delta, finish_reason) =>
          JSON.stringify({
            id: "retry-fixture",
            object: "chat.completion.chunk",
            created: 1,
            model: "local",
            choices: [{ index: 0, delta, finish_reason }],
          });
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.end(
          `data: ${chunk({ role: "assistant", content: text }, null)}\n\ndata: ${chunk({}, first && failure === "truncated" ? "length" : "stop")}\n\ndata: [DONE]\n\n`,
        );
      });
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      let session;
      t.after(async () => {
        session?.dispose();
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
        for (const [key, value] of Object.entries(saved)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
        rmSync(dir, { recursive: true, force: true });
      });
      const runtime = await ModelRuntime.create({
        authPath: join(dir, "auth.json"),
        modelsPath: null,
        modelsStorePath: join(dir, "models-store.json"),
        allowModelNetwork: false,
        refreshOnCreate: false,
      });
      runtime.registerProvider("retry-fixture", {
        baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
        api: "openai-completions",
        apiKey: "local-test-only",
        models: [
          {
            id: "local",
            name: "Offline retry",
            reasoning: false,
            input: ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 128000,
            maxTokens: 4096,
          },
        ],
      });
      const settings = SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } });
      const loader = new DefaultResourceLoader({
        cwd: dir,
        agentDir: join(dir, "agent"),
        settingsManager: settings,
        noExtensions: true,
        additionalExtensionPaths: [entry],
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        noContextFiles: true,
      });
      await loader.reload();
      assert.deepEqual(loader.getExtensions().errors, []);
      const manager = SessionManager.inMemory();
      ({ session } = await createAgentSession({
        cwd: dir,
        agentDir: join(dir, "agent"),
        modelRuntime: runtime,
        model: runtime.getModel("retry-fixture", "local"),
        thinkingLevel: "off",
        noTools: "all",
        resourceLoader: loader,
        sessionManager: manager,
        settingsManager: settings,
      }));
      await session.bindExtensions({ mode: "print", onError: (error) => errors.push(error) });
      await session.prompt("请检查 `file.ts`");
      assert.deepEqual(
        counts,
        { input: 2, output: 2, main: 1 },
        "Exactly two HTTP requests per failed translation, no SDK retries",
      );
      const records = manager
        .getBranch()
        .filter((row) => ["prompt-translation", "output-translation"].includes(row.customType));
      assert.deepEqual(
        records.map((row) => row.data.status),
        ["translated", "translated"],
      );
      assert.equal(records[0].data.original, "请检查 `file.ts`");
      assert.equal(records[1].data.translated, "已完成测试回答。");
      for (const direction of ["input", "output"]) {
        const pair = requests.filter((row) => row.direction === direction).map((row) => row.request);
        assert.equal(textOf(pair[0].messages.at(-1)), textOf(pair[1].messages.at(-1)));
        assert.equal(pair[0].model, pair[1].model);
        assert.ok(pair.every((request) => request.messages.length === 2 && !request.tools?.length));
      }
      await session.prompt("Continue with the original answer in context.");
      assert.deepEqual(counts, { input: 2, output: 3, main: 2 });
      const main = requests.filter((row) => row.direction === "main");
      assert.ok(main.every(({ request }) => !/请检查|已完成测试回答|Translator ·/.test(JSON.stringify(request))));
      assert.ok(JSON.stringify(main[1].request).includes("Completed fixture answer."));
      assert.deepEqual(errors, []);
    },
  );
