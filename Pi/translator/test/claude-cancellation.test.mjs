import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { readRecords } from "../shared/history.mjs";

const available = spawnSync("claude", ["--version"], { encoding: "utf8" }).status === 0;
const root = fileURLToPath(new URL("..", import.meta.url));
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// The native kit exercises the actual band Button and both directions. This
// real-host fixture additionally checks native turn.abort propagation and that
// stream.return() cuts a waiting bridge/Pi child, not only its eventual result.
// Headless output still waits in its step to preserve native notice persistence;
// attached-surface interruption resistance is covered in claude-tasks.test.mjs.
for (const backend of ["native", "pi"])
  test(
    `real Claude ${backend}: native turn.abort cancels output and leaves the original answer intact`,
    {
      skip: !available && "Claude Code not installed",
      timeout: 25000,
    },
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "translation-claude-cancel-"));
      const id = randomUUID();
      const pidPath = join(dir, "pi.pid");
      const statePath = join(dir, "states.jsonl");
      const cancelledPath = join(dir, "cancelled");
      const observer = join(dir, "observer");
      let nativeRequests = 0,
        mainRequests = 0,
        nativeClosed = false;
      const server = createServer(async (req, res) => {
        let body = "";
        for await (const chunk of req) body += chunk;
        if (!req.url.includes("/messages") || req.url.includes("count_tokens")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          return res.end(JSON.stringify({ input_tokens: 1 }));
        }
        const input = JSON.parse(body);
        if (JSON.stringify(input.system).includes("response translator")) {
          nativeRequests++;
          res.on("close", () => {
            nativeClosed = true;
          });
          return; // Deliberately pending; no paid service and no successful reply.
        }
        mainRequests++;
        const usage = { input_tokens: 1, output_tokens: 4, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
        const message = {
          id: `msg_${randomUUID()}`,
          type: "message",
          role: "assistant",
          model: "claude-sonnet-4-6",
          content: [{ type: "text", text: "Original answer retained." }],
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
          { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Original answer retained." } },
          { type: "content_block_stop", index: 0 },
          { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage },
          { type: "message_stop" },
        ];
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.end(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""));
      });
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      const config = join(dir, "translate.json");
      writeFileSync(config, JSON.stringify({ claudeBackend: backend, outputEnabled: true, timeoutMs: 10000 }));
      const fakePi = join(dir, "fake-pi.mjs");
      writeFileSync(
        fakePi,
        `#!/usr/bin/env node\nimport { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(pidPath)}, String(process.pid));\nsetInterval(() => {}, 1000);\n`,
        { mode: 0o755 },
      );
      mkdirSync(join(dir, ".agents", "hooks"), { recursive: true });
      symlinkSync(root, join(dir, ".agents", "hooks", "translator"), "dir");
      mkdirSync(join(dir, "claude", "skills"), { recursive: true });
      symlinkSync(join(root, "claude-code"), join(dir, "claude", "skills", "translator"), "dir");
      mkdirSync(join(observer, ".claude-plugin"), { recursive: true });
      mkdirSync(join(observer, "hooks"));
      writeFileSync(
        join(observer, ".claude-plugin", "plugin.json"),
        JSON.stringify({ name: "translation-cancel-fixture", version: "1.0.0" }),
      );
      writeFileSync(join(observer, "hooks", "hooks.json"), JSON.stringify({ modules: ["./register.js"] }));
      writeFileSync(
        join(observer, "hooks", "register.js"),
        `
let turnId;
async function cancel($) {
  // Do not turn a slow subprocess startup into a false cancellation pass/fail.
  // The test must interrupt a Pi child that demonstrably started, not its worker.
  if (${JSON.stringify(backend)} === 'pi') {
    for (let attempt = 0; attempt < 40; attempt++) {
      const ready = await $.process.run(['node', '-e', 'process.exit(require("node:fs").existsSync(process.argv[1]) ? 0 : 1)', ${JSON.stringify(pidPath)}]);
      if (ready.exitCode === 0) break;
      if (attempt === 39) throw new Error('Fixture Pi child never started');
      await $.clock.sleep(25);
    }
  }
  await $.process.run(['node', '-e', 'require("node:fs").writeFileSync(process.argv[1], "cancelled")', ${JSON.stringify(cancelledPath)}]);
  await $.turn.abort({ turnId });
}
export function register(on) {
  on('turn.start', async ($, e, next) => { turnId = e.turnId; return next(e); });
  on('model.complete', async ($, e, next) => {
    const timer = $.clock.after(600, () => cancel($));
    try { return await next(e); } finally { timer.cancel(); }
  });
  on('process.spawn', async function* ($, e, next) {
    const request = JSON.parse(e.input || '{}');
    if (request.operation !== 'output' || ${JSON.stringify(backend)} !== 'pi') return yield* next(e);
    const timer = $.clock.after(600, () => cancel($));
    try { return yield* next(e); } finally { timer.cancel(); }
  });
  on('state.set', { plugin: 'translator', key: 'answers' }, async ($, e, next) => {
    await $.process.run(['node', '-e', 'require("node:fs").appendFileSync(process.argv[1], require("node:fs").readFileSync(0))', ${JSON.stringify(statePath)}], { stdin: JSON.stringify(e) + '\\n' });
    return next(e);
  });
}`,
      );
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
        TRANSLATOR_CONFIG: config,
        TRANSLATOR_PI: fakePi,
        TRANSLATOR_DISABLE: "0",
        TRANSLATOR_NO_PERSIST: "0",
        CLAUDE_CODE_PLUGIN_DIRS: "",
      };
      try {
        const result = await new Promise((resolve, reject) => {
          const child = spawn(
            "claude",
            [
              "-p",
              "Check output cancellation.",
              "--plugin-dir",
              observer,
              "--setting-sources",
              "user",
              "--strict-mcp-config",
              "--mcp-config",
              '{"mcpServers":{}}',
              "--tools",
              "",
              "--system-prompt",
              "You are the offline test fixture.",
              "--model",
              "claude-sonnet-4-6",
              "--session-id",
              id,
              "--output-format",
              "json",
              "--debug-file",
              join(dir, "debug.log"),
            ],
            {
              cwd: dir,
              env,
              stdio: ["ignore", "pipe", "pipe"],
              timeout: 15000,
              killSignal: "SIGKILL",
            },
          );
          let out = "",
            err = "";
          child.stdout.on("data", (chunk) => {
            out += chunk;
          });
          child.stderr.on("data", (chunk) => {
            err += chunk;
          });
          child.on("error", reject);
          child.on("close", (code, signal) => resolve({ code, signal, out, err }));
        });
        assert.equal(result.signal, null, `The fixture must finish without its timeout: ${JSON.stringify(result)}`);
        assert.ok(existsSync(cancelledPath), `Native turn.abort was actually requested; artifacts: ${dir}`);
        assert.equal(mainRequests, 1);
        assert.match(
          result.out,
          /Original answer retained/,
          "Cancelling translation never removes the original answer",
        );
        assert.equal(existsSync(statePath), false, "No cancelled output is published to the answer drawing");
        const journal = readRecords(join(dir, "claude-sessions", `${id}.jsonl`));
        assert.ok(journal.some((row) => row.status === "started" && row.direction === "output"));
        assert.ok(!journal.some((row) => row.status === "translated"));
        if (backend === "native") {
          assert.equal(nativeRequests, 1);
          assert.equal(nativeClosed, true, "Native completion AbortSignal closes the pending HTTP exchange");
        } else {
          assert.equal(nativeRequests, 0);
          assert.ok(existsSync(pidPath), "The optional Pi child really started");
          const pid = Number(readFileSync(pidPath, "utf8"));
          for (let attempt = 0; attempt < 20 && alive(pid); attempt++) await sleep(25);
          assert.equal(alive(pid), false, "Closing the host stream terminates the bridge’s Pi subprocess");
        }
      } finally {
        if (existsSync(pidPath)) {
          const pid = Number(readFileSync(pidPath, "utf8"));
          if (alive(pid)) process.kill(pid, "SIGKILL");
        }
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
        if (process.env.KEEP_TRANSLATION_TEST !== "1") rmSync(dir, { recursive: true, force: true });
      }
    },
  );
