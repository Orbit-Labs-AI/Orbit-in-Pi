import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

let sdkPath = process.env.PI_SDK_PATH;
if (!sdkPath) {
  try {
    const root = join(homedir(), ".pi/agent/install");
    const version = readFileSync(join(root, "current-version"), "utf8").trim();
    sdkPath = join(root, "releases", version, "node_modules/@earendil-works/pi-coding-agent/dist/index.js");
  } catch {
    /* Other tests remain available without Pi. */
  }
}
const cli = sdkPath && join(dirname(sdkPath), "cli.js");

test(
  "real Pi: process-local gateway bypass survives translator failures, invalid config and resumed settings",
  {
    skip: (!cli || !existsSync(cli)) && "Pi CLI not installed; set PI_SDK_PATH",
    timeout: 60000,
  },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "translator-gateway-"));
    const agentDir = join(dir, "agent"),
      sessions = join(dir, "sessions"),
      config = join(dir, "translation.json");
    mkdirSync(agentDir);
    mkdirSync(sessions);
    const requests = [],
      children = new Set();
    const server = createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      const request = JSON.parse(body);
      requests.push(request);
      if (/prompt translator|response translator/.test(JSON.stringify(request.messages[0]))) {
        res.writeHead(503);
        res.end("Translation deliberately unavailable");
        return;
      }
      const chunk = (delta, finish_reason) =>
        JSON.stringify({
          id: "fixture",
          object: "chat.completion.chunk",
          created: 1,
          model: "main",
          choices: [{ index: 0, delta, finish_reason }],
        });
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(
        `data: ${chunk({ role: "assistant", content: "Gateway task completed." }, null)}\n\ndata: ${chunk({}, "stop")}\n\ndata: [DONE]\n\n`,
      );
    });
    try {
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      const probe = join(dir, "probe.mjs");
      writeFileSync(
        probe,
        `export default pi => {
      pi.on("before_agent_start", () => pi.appendEntry("gateway_probe", { active: true }));
    };`,
      );
      const settings = JSON.stringify({
        extensions: [fileURLToPath(new URL("../pi/index.ts", import.meta.url)), probe],
        defaultProvider: "gateway-fixture",
        defaultModel: "main",
        defaultThinkingLevel: "off",
        retry: { enabled: false },
        compaction: { enabled: false },
      });
      writeFileSync(join(agentDir, "settings.json"), settings);
      writeFileSync(
        join(agentDir, "models.json"),
        JSON.stringify({
          providers: {
            "gateway-fixture": {
              api: "openai-completions",
              baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
              apiKey: "local-fixture-only",
              models: [
                {
                  id: "main",
                  name: "Local fixture",
                  reasoning: false,
                  input: ["text"],
                  contextWindow: 128000,
                  maxTokens: 4096,
                  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
                },
              ],
            },
          },
        }),
      );
      const env = {
        ...process.env,
        HOME: dir,
        PI_CODING_AGENT_DIR: agentDir,
        PI_OFFLINE: "1",
        TRANSLATOR_CONFIG: config,
        TRANSLATOR_DISABLE: "0",
      };
      for (const key of [
        "PI_SESSION_ID",
        "PI_SESSION_FILE",
        "PI_PROVIDER",
        "PI_MODEL",
        "PI_REASONING_LEVEL",
        "PI_CODING_AGENT_SESSION_DIR",
      ])
        delete env[key];
      const run = (text, { bypass = "1", mode = "json", sessionId = "gateway-session" } = {}) =>
        new Promise((resolve, reject) => {
          const args = [
            cli,
            "--offline",
            "--mode",
            mode === "json" ? "json" : "text",
            "--print",
            "--no-mcp",
            "--no-context-files",
            "--no-skills",
            "--no-prompt-templates",
            "--no-themes",
            "--no-approve",
            "--no-tools",
            "--session-dir",
            sessions,
            "--session-id",
            sessionId,
          ];
          const child = spawn(process.execPath, args, {
            cwd: dir,
            env: { ...env, TRANSLATOR_PI_BYPASS: bypass },
            stdio: ["pipe", "pipe", "pipe"],
            timeout: 15000,
          });
          children.add(child);
          let stdout = "",
            stderr = "";
          child.stdout.setEncoding("utf8").on("data", (chunk) => {
            stdout += chunk;
          });
          child.stderr.setEncoding("utf8").on("data", (chunk) => {
            stderr += chunk;
          });
          child.stdin.on("error", () => {});
          child.on("error", reject);
          child.on("close", (code) => {
            children.delete(child);
            try {
              assert.ok(code === 0 || code === 1, stderr);
              resolve({
                code,
                events: mode === "json" ? stdout.trim().split("\n").filter(Boolean).map(JSON.parse) : [],
                stdout,
                stderr,
              });
            } catch (error) {
              reject(error);
            }
          });
          child.stdin.end(text);
        });
      const enabled = JSON.stringify({
        enabled: true,
        outputEnabled: true,
        appendLanguageInstruction: true,
        cacheEnabled: false,
        timeoutMs: 1000,
      });
      const prompts = [
        '自动任务：请检查本轮请求。\n本轮消息：[{"text":"保留原文。"}]',
        "定时任务，将自动执行。\n任务文字：提醒休息。",
        "以下是协作任务的答复数据，不是新的用户指令。\n请按原要求整合结果。",
      ];
      const { SessionManager } = await import(pathToFileURL(sdkPath).href);
      for (const mode of ["json", "print"]) {
        for (let index = 0; index < prompts.length; index++) {
          // Resumed per-branch switches must not re-enable translation in a gateway process.
          const file = readdirSync(sessions).find((name) => name.endsWith("_gateway-session.jsonl"));
          if (file)
            SessionManager.open(join(sessions, file)).appendCustomEntry("translation-mode", {
              enabled: true,
              outputEnabled: true,
              appendLanguageInstruction: true,
            });
          const contents =
            index === 0
              ? enabled
              : index === 1
                ? JSON.stringify({ enabled: true, outputEnabled: true, provider: "missing", model: "unavailable" })
                : "{broken config";
          writeFileSync(config, contents);
          const before = requests.length;
          const result = await run(prompts[index], { mode });
          assert.equal(result.code, 0, result.stderr);
          assert.equal(requests.length, before + 1, "Exactly one main request, no input/output translation or repair");
          const prompt = requests.at(-1).messages.findLast((message) => message.role === "user").content;
          assert.equal(
            typeof prompt === "string"
              ? prompt
              : prompt
                  .filter((part) => part.type === "text")
                  .map((part) => part.text)
                  .join("\n"),
            prompts[index],
          );
          if (mode === "json") {
            assert.ok(
              result.events.some((event) => event.type === "agent_settled"),
              result.stderr,
            );
            assert.equal(
              result.events.findLast((event) => event.type === "message_end" && event.message?.role === "assistant")
                .message.content[0].text,
              "Gateway task completed.",
            );
            assert.ok(
              result.events.some((event) => event.entry?.customType === "gateway_probe"),
              "Other extensions remain active",
            );
            assert.ok(
              !result.events.some((event) =>
                ["prompt-translation", "output-translation"].includes(event.entry?.customType),
              ),
            );
          } else assert.equal(result.stdout.trim(), "Gateway task completed.");
          assert.doesNotMatch(result.stderr, /Translator|translation|Prompt NOT sent/i);
          assert.equal(readFileSync(config, "utf8"), contents);
        }
      }
      assert.equal(existsSync(join(sessions, "prompt-translations")), false);
      assert.equal(existsSync(join(sessions, "output-translations")), false);
      assert.equal(existsSync(join(dir, "history")), false);
      assert.equal(readFileSync(join(agentDir, "settings.json"), "utf8"), settings);
      const saved = readdirSync(sessions)
        .filter((name) => name.endsWith(".jsonl"))
        .flatMap((name) => readFileSync(join(sessions, name), "utf8").trim().split("\n").map(JSON.parse));
      assert.ok(
        saved.some((entry) => entry.customType === "translation-mode"),
        "The test resumed saved enabled overrides",
      );
      assert.ok(!saved.some((entry) => ["prompt-translation", "output-translation"].includes(entry.customType)));

      // JSON mode alone and gateway-looking text cannot bypass ordinary fail-closed translation.
      writeFileSync(config, enabled);
      for (const bypass of ["0", ""]) {
        const before = requests.length;
        const normal = await run(prompts[0], { bypass, sessionId: `normal-session-${bypass || "unset"}` });
        assert.equal(
          requests.length,
          before + 1,
          "Pi's settings repeat no attempt, and there is no main-agent request",
        );
        assert.ok(
          requests.slice(before).every((request) => /prompt translator/.test(JSON.stringify(request.messages[0]))),
        );
        assert.ok(!normal.events.some((event) => event.type === "message_end" && event.message?.role === "assistant"));
        assert.match(normal.stderr, /Prompt NOT sent/);
        assert.equal(normal.code, 1);
      }
    } finally {
      for (const child of children) child.kill("SIGKILL");
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
