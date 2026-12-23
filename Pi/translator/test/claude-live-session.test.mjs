import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readRecords } from "../shared/history.mjs";

const version = spawnSync("claude", ["--version"], { encoding: "utf8" });
const source = fileURLToPath(new URL("..", import.meta.url));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A local Messages API fixture: translations answer at once; main requests follow
// a script, so a turn can be held open while the test types into it.
async function fixture() {
  // `requests`: every main-model request, as sent.
  const script = [],
    requests = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (!req.url.includes("/messages") || req.url.includes("count_tokens")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ input_tokens: 20 }));
    }
    const input = JSON.parse(body);
    const system = JSON.stringify(input.system);
    let content;
    if (system.includes("prompt translator") || system.includes("response translator")) {
      const { content: body } = input.messages[0];
      const text =
        typeof body === "string"
          ? body
          : body
              .filter((part) => part.type === "text")
              .map((part) => part.text)
              .join("\n");
      const translated = system.includes("response translator")
        ? `【中文】${text}`
        : text
            .replace("插入的提示", "The inserted prompt.")
            .replace("排队的提示", "The queued prompt.")
            .replace("请检查", "Please check.");
      content = [{ type: "text", text: `${translated}\n${system.match(/__TRANSLATION_END_[a-f0-9]{32}__/)[0]}` }];
    } else if (system.includes("offline test fixture")) {
      requests.push(JSON.stringify(input));
      const step = script.shift() || { text: "Result ready." };
      if (step.delay) await sleep(step.delay);
      content = step.read
        ? [
            {
              type: "tool_use",
              id: `toolu_${randomUUID().replaceAll("-", "").slice(0, 24)}`,
              name: "Read",
              input: { file_path: step.read },
            },
          ]
        : [{ type: "text", text: step.text }];
    } else content = [{ type: "text", text: "Fixture side reply." }];
    const usage = { input_tokens: 20, output_tokens: 4, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    const stop = content[0].type === "tool_use" ? "tool_use" : "end_turn";
    const message = {
      id: `msg_${randomUUID()}`,
      type: "message",
      role: "assistant",
      model: input.model,
      content,
      stop_reason: stop,
      stop_sequence: null,
      usage,
    };
    if (!input.stream) {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify(message));
    }
    const events = [
      { type: "message_start", message: { ...message, content: [], stop_reason: null } },
      ...content.flatMap((block, index) =>
        block.type === "text"
          ? [
              { type: "content_block_start", index, content_block: { type: "text", text: "" } },
              { type: "content_block_delta", index, delta: { type: "text_delta", text: block.text } },
              { type: "content_block_stop", index },
            ]
          : [
              {
                type: "content_block_start",
                index,
                content_block: { type: "tool_use", id: block.id, name: block.name, input: {} },
              },
              {
                type: "content_block_delta",
                index,
                delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) },
              },
              { type: "content_block_stop", index },
            ],
      ),
      { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage },
      { type: "message_stop" },
    ];
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { script, requests, server, url: `http://127.0.0.1:${server.address().port}` };
}

// One long-lived headless session (the SDK's form) on a copy of this checkout,
// with the plugin folder watched, so that editing the copy reloads the mod.
test(
  "real Claude long-lived session: originals under mid-turn prompts, and translation across a hot reload",
  {
    skip: version.status !== 0 && "Claude Code not installed",
    timeout: 120000,
  },
  async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "translator-live-session-")));
    const copy = join(dir, "translator");
    for (const part of ["pi", "shared", "claude-code"]) {
      cpSync(join(source, part), join(copy, part), {
        recursive: true,
        filter: (path) => !/\.claude-plugin\/types\/claude-code/.test(path),
      });
    }
    cpSync(join(source, "package.json"), join(copy, "package.json"));
    // No ~/.agents/hooks/translator link: the mod must run the worker beside itself.
    const configPath = join(dir, "translator.json");
    writeFileSync(configPath, JSON.stringify({ enabled: true, outputEnabled: true, timeoutMs: 8000 }));
    const notes = join(dir, "notes.txt");
    writeFileSync(notes, "fixture file\n");
    const f = await fixture();
    const sessionId = randomUUID();
    const env = {
      ...process.env,
      HOME: dir,
      CLAUDE_CONFIG_DIR: join(dir, "claude"),
      ANTHROPIC_API_KEY: "offline-fixture-only",
      ANTHROPIC_AUTH_TOKEN: "",
      ANTHROPIC_BASE_URL: f.url,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      DISABLE_TELEMETRY: "1",
      DISABLE_ERROR_REPORTING: "1",
      CLAUDE_CODE_USE_BEDROCK: "0",
      CLAUDE_CODE_USE_VERTEX: "0",
      CLAUDE_CODE_USE_FOUNDRY: "0",
      CLAUDE_CODE_PLUGIN_DIRS: "",
      CLAUDE_CODE_PLUGIN_DIR_WATCH: "1",
      TRANSLATOR_CONFIG: configPath,
      TRANSLATOR_PI: "/no-pi-on-this-machine",
      TRANSLATOR_DISABLE: "0",
      TRANSLATOR_NO_PERSIST: "0",
    };
    const child = spawn(
      "claude",
      [
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--session-id",
        sessionId,
        "--plugin-dir",
        join(copy, "claude-code"),
        "--setting-sources",
        "",
        "--strict-mcp-config",
        "--mcp-config",
        '{"mcpServers":{}}',
        "--tools",
        "Read",
        "--allowedTools",
        "Read",
        "--system-prompt",
        "You are the offline test fixture.",
        "--model",
        "claude-sonnet-4-6",
        "--debug-file",
        join(dir, "debug.log"),
      ],
      { cwd: dir, env, stdio: ["pipe", "pipe", "pipe"] },
    );
    const events = [],
      waiters = [];
    let buffer = "",
      stderr = "";
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      for (let end; (end = buffer.indexOf("\n")) >= 0; buffer = buffer.slice(end + 1)) {
        let event;
        try {
          event = JSON.parse(buffer.slice(0, end));
        } catch {
          continue;
        }
        events.push(event);
        for (const waiter of waiters.slice())
          if (waiter.test(event)) {
            waiters.splice(waiters.indexOf(waiter), 1);
            waiter.resolve(event);
          }
      }
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const waitFor = (test, ms = 30000) =>
      new Promise((resolve, reject) => {
        waiters.push({ test, resolve });
        setTimeout(() => reject(new Error(`Timed out; stderr: ${stderr.slice(-800)}; artifacts: ${dir}`)), ms).unref();
      });
    const result = (text) => waitFor((event) => event.type === "result" && String(event.result).includes(text));
    const send = (text) =>
      child.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content: text } }) + "\n");
    const journal = () => readRecords(join(dir, "claude-sessions", `${sessionId}.jsonl`));
    const transcript = () => {
      for (const workspace of readdirSync(join(dir, "claude", "projects"))) {
        const path = join(dir, "claude", "projects", workspace, `${sessionId}.jsonl`);
        if (existsSync(path)) return readRecords(path);
      }
      return [];
    };
    // The transcript row a translated prompt was linked to, by its original.
    const linkedRow = async (original) => {
      for (let tries = 0; tries < 40; tries++) {
        const done = journal().find(
          (record) => record.direction === "input" && record.status === "translated" && record.original === original,
        );
        const link = done && journal().find((record) => record.linkedRow && record.requestId === done.requestId);
        const row = link && transcript().find((record) => record.uuid === link.linkedRow);
        if (row) return row;
        await sleep(250);
      }
      assert.fail(`No transcript row is linked to the translation of ${original}; artifacts: ${dir}`);
    };
    const outputs = () => journal().filter((record) => record.direction === "output" && record.status === "translated");
    try {
      send("请检查");
      await result("Result ready.");
      assert.equal((await linkedRow("请检查")).type, "user");

      // Typed while a turn runs, at a tool boundary: folded into that turn.
      f.script.push({ delay: 2500, read: notes }, { text: "Saw both." });
      send("请检查");
      await sleep(800);
      send("插入的提示");
      await result("Saw both.");
      const folded = await linkedRow("插入的提示");
      assert.equal(folded.type, "attachment");
      assert.equal(folded.attachment.type, "queued_command");
      // Like a prompt row, the stored queued_command holds the English the model read.
      assert.deepEqual(
        f.requests.filter((body) => /\p{Script=Han}/u.test(body)),
        [],
        "No main-model request carries the Chinese",
      );
      assert.equal(folded.attachment.prompt, "The inserted prompt.");
      assert.match(
        JSON.stringify(folded.rendered),
        /The inserted prompt\./,
        "Its rendering, which the model reads, is the English",
      );

      // Typed while a turn without tools runs: stored when it runs as its own turn.
      f.script.push({ delay: 2500, text: "Second answer." });
      send("请检查");
      await sleep(800);
      send("排队的提示");
      await result("Second answer.");
      await result("Result ready.");
      const queued = await linkedRow("排队的提示");
      assert.equal(queued.type, "user");
      assert.match(JSON.stringify(queued.message), /The queued prompt\./);

      // An update to the mod's files reloads it between turns; the session keeps
      // translating and drawing answers without a restart.
      const before = outputs().length;
      const update = () =>
        appendFileSync(join(copy, "claude-code", "hooks", "register.js"), "\n// An update while the session runs.\n");
      // Claude Code 2.1.354 notes a reload in its debug log only. macOS sometimes drops a file event: update again then.
      const reloaded = () =>
        /hooks module translator@inline reloaded/.test(readFileSync(join(dir, "debug.log"), "utf8"));
      for (let tries = 0; tries < 60 && !reloaded(); tries++) {
        if (tries % 16 === 0) update();
        await sleep(250);
      }
      assert.ok(reloaded(), `The mod reloaded between turns; artifacts: ${dir}`);
      f.script.push({ text: "After the update." });
      send("请检查");
      await result("After the update.");
      for (let tries = 0; tries < 40 && outputs().length === before; tries++) await sleep(250);
      const after = outputs().at(-1);
      assert.equal(after.original, "After the update.");
      const row = transcript().find(
        (record) =>
          record.uuid ===
          journal().find((record) => record.linkedRow && record.requestId === after.requestId)?.linkedRow,
      );
      assert.equal(row?.type, "assistant", `The answer after the reload is linked to its reply row; artifacts: ${dir}`);
    } finally {
      child.stdin.end();
      await sleep(500);
      child.kill("SIGKILL");
      f.server.closeAllConnections();
      await new Promise((resolve) => f.server.close(resolve));
      if (process.env.KEEP_TRANSLATION_TEST !== "1") rmSync(dir, { recursive: true, force: true });
    }
  },
);
