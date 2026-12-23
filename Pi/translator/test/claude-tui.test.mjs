import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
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

const claude = spawnSync("claude", ["--version"], { encoding: "utf8" });
const tmux = spawnSync("tmux", ["-V"], { encoding: "utf8" });
const source = fileURLToPath(new URL("..", import.meta.url));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The real interactive terminal UI, driven through tmux, against a local Messages
// API fixture: what a person sees under prompts typed mid-turn, under an answer
// whose turn outlived a reload of the mod, and after resuming the session.
test(
  "real Claude terminal: originals under mid-turn prompts, one drawn answer across a mid-turn reload, redrawn on resume, older English history restored",
  {
    skip: claude.status !== 0 ? "Claude Code not installed" : tmux.status !== 0 && "tmux not installed",
    timeout: 180000,
  },
  async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "translator-tui-")));
    const copy = join(dir, "translator");
    for (const part of ["pi", "shared", "claude-code"]) {
      cpSync(join(source, part), join(copy, part), {
        recursive: true,
        filter: (path) => !/\.claude-plugin\/types\/claude-code/.test(path),
      });
    }
    cpSync(join(source, "package.json"), join(copy, "package.json"));
    const configPath = join(dir, "translator.json");
    writeFileSync(configPath, JSON.stringify({ enabled: true, outputEnabled: true, timeoutMs: 8000 }));
    const notes = join(dir, "notes.txt");
    writeFileSync(notes, "fixture file\n");
    const key = "sk-ant-offline-fixture-only-0123456789abcdef";
    mkdirSync(join(dir, "claude"));
    writeFileSync(
      join(dir, "claude", ".claude.json"),
      JSON.stringify({
        hasCompletedOnboarding: true,
        lastOnboardingVersion: "9.9.9",
        theme: "dark",
        customApiKeyResponses: { approved: [key.slice(-20)], rejected: [] },
        projects: { [dir]: { hasTrustDialogAccepted: true } },
      }),
    );
    const script = [];
    let inputCalls = 0;
    const mainRequests = [];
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
        if (system.includes("prompt translator")) inputCalls++;
        const { content: part } = input.messages[0];
        const text =
          typeof part === "string"
            ? part
            : part
                .filter((p) => p.type === "text")
                .map((p) => p.text)
                .join("\n");
        const translated = system.includes("response translator")
          ? `【中文】${text}`
          : text
              .replace("插入的提示", "The inserted prompt.")
              .replace("排队的提示", "The queued prompt.")
              .replace("请检查", "Please check.")
              .replace("，谢谢", " Thanks.");
        content = [{ type: "text", text: `${translated}\n${system.match(/__TRANSLATION_END_[a-f0-9]{32}__/)[0]}` }];
      } else if (system.includes("offline test fixture")) {
        mainRequests.push(input);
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
    const sessionId = randomUUID(),
      socket = `translator-test-${sessionId.slice(0, 8)}`;
    const env = {
      HOME: dir,
      PATH: process.env.PATH,
      TERM: "xterm-256color",
      CLAUDE_CONFIG_DIR: join(dir, "claude"),
      ANTHROPIC_API_KEY: key,
      ANTHROPIC_AUTH_TOKEN: "",
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      DISABLE_TELEMETRY: "1",
      DISABLE_ERROR_REPORTING: "1",
      DISABLE_AUTOUPDATER: "1",
      CLAUDE_CODE_PLUGIN_DIRS: "",
      TRANSLATOR_CONFIG: configPath,
      TRANSLATOR_PI: "/no-pi-on-this-machine",
      TRANSLATOR_DISABLE: "0",
      TRANSLATOR_NO_PERSIST: "0",
    };
    const debugLog = join(dir, "debug.log");
    const quote = (text) => `'${String(text).replaceAll("'", "'\\''")}'`;
    const command = (session) =>
      [
        "env",
        "-i",
        ...Object.entries(env).map(([name, value]) => `${name}=${value}`),
        "claude",
        ...session,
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
        debugLog,
      ]
        .map(quote)
        .join(" ");
    const tm = (...args) => execFileSync("tmux", ["-L", socket, ...args], { encoding: "utf8" });
    let socketPath;
    const screen = () => tm("capture-pane", "-p", "-t", "t", "-S", "-500");
    const draftScreen = () => screen().split("\n").slice(-9).join("\n");
    const waitScreen = async (pattern, ms = 30000) => {
      for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) if (pattern.test(screen())) return screen();
      assert.fail(`Timed out waiting for ${pattern}; artifacts: ${dir}\n${screen()}`);
    };
    const type = async (text) => {
      tm("send-keys", "-t", "t", "-l", text);
      await sleep(300);
    };
    const keys = (...names) => tm("send-keys", "-t", "t", ...names);
    // A prompt row, then the original drawn under it.
    const under = (english, original) =>
      new RegExp(
        `❯ ${english.replaceAll(".", "\\.")}\\s*\\n\\s+Translator · Input · original · display only\\s*\\n\\s+${original}`,
      );
    const outputs = (original) =>
      readRecords(join(dir, "claude-sessions", `${sessionId}.jsonl`)).filter(
        (record) => record.direction === "output" && record.status === "translated" && record.original === original,
      );
    // Claude Code's own prompt history: what Up/Down and Ctrl+R show.
    const history = () =>
      readFileSync(join(dir, "claude", "history.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line).display);
    try {
      tm("new-session", "-d", "-s", "t", "-x", "150", "-y", "60", "-c", dir, command(["--session-id", sessionId]));
      socketPath = tm("display-message", "-p", "#{socket_path}").trim();
      await waitScreen(/Translator · Input/);
      await type("请检查");
      keys("Enter");
      await waitScreen(/【中文】Result ready\./);
      assert.match(screen(), under("Please check.", "请检查"));
      assert.equal(inputCalls, 1);
      assert.deepEqual(
        history(),
        ["请检查"],
        "The prompt history keeps what was typed, so Up never shows the English first",
      );
      writeFileSync(
        configPath,
        JSON.stringify({ enabled: true, outputEnabled: true, cacheEnabled: false, timeoutMs: 8000 }),
      );
      keys("Up");
      await waitScreen(/❯\s+请检查\s*\n/);
      keys("Down");
      await sleep(300);
      assert.doesNotMatch(screen(), /❯\s+请检查\s*\n/, "Down restores the empty draft, not English");
      keys("Up");
      await waitScreen(/❯\s+请检查\s*\n/);
      const beforeReplay = mainRequests.length;
      keys("Enter");
      for (let end = Date.now() + 15000; Date.now() < end && mainRequests.length === beforeReplay; await sleep(100)) {}
      assert.equal(mainRequests.length, beforeReplay + 1, "Sending recalled Chinese starts one main turn");
      await sleep(800);
      assert.equal(inputCalls, 1, "Explicit history replay uses its saved translation even with automatic cache off");
      writeFileSync(configPath, JSON.stringify({ enabled: true, outputEnabled: true, timeoutMs: 8000 }));
      assert.ok(
        !JSON.stringify(mainRequests.at(-1).messages).includes("请检查"),
        "History originals never enter model context",
      );
      assert.match(JSON.stringify(mainRequests.at(-1).messages), /Please check\./);
      assert.ok(
        readRecords(join(dir, "claude-sessions", `${sessionId}.jsonl`)).some(
          (record) => record.direction === "input" && record.reused && record.original === "请检查",
        ),
      );

      // Typed English is not a recalled draft, even if an identical translation exists.
      await type("Please check.");
      await sleep(500);
      assert.match(draftScreen(), /❯\s+Please check\./);
      keys("C-u");
      await sleep(200);
      await type("插入的提示");
      keys("Enter");
      await waitScreen(under("The inserted prompt.", "插入的提示"));
      await sleep(600);
      const beforeEdit = inputCalls;
      keys("Up");
      await waitScreen(/❯\s+插入的提示\s*\n/);
      keys("Up");
      await waitScreen(/❯\s+请检查\s*\n/);
      keys("Down");
      await waitScreen(/❯\s+插入的提示\s*\n/);
      keys("C-e");
      await type("，谢谢");
      assert.match(draftScreen(), /❯\s+插入的提示，谢谢/);
      keys("Enter");
      await waitScreen(under("The inserted prompt. Thanks.", "插入的提示，谢谢"));
      assert.equal(inputCalls, beforeEdit + 1, "Editing recalled Chinese performs one fresh translation");
      await sleep(600);

      // Ctrl+X Ctrl+S sends a prompt into the running turn: it is stored with the turn.
      script.push({ delay: 3500, read: notes }, { text: "Saw both." });
      await type("请检查");
      keys("Enter");
      await sleep(1200);
      await type("插入的提示");
      keys("C-x");
      await sleep(150);
      keys("C-s");
      await waitScreen(/【中文】Saw both\./);
      assert.match(screen(), under("The inserted prompt.", "插入的提示"));

      // Enter while a turn without tools runs: the prompt waits for its own turn.
      script.push({ delay: 3000, text: "Second answer." });
      await type("请检查");
      keys("Enter");
      await sleep(1000);
      await type("排队的提示");
      keys("Enter");
      await waitScreen(under("The queued prompt.", "排队的提示"));

      // The mod's files change while a turn runs, and /translator (an immediate
      // command) makes Claude Code reload it before the turn ends.
      script.push({ delay: 4000, text: "Answer across a reload." });
      await type("请检查");
      keys("Enter");
      await sleep(1000);
      appendFileSync(join(copy, "claude-code", "hooks", "register.js"), "\n// An update while the session runs.\n");
      await sleep(700);
      await type("/translator status");
      keys("Enter");
      await waitScreen(/【中文】Answer across a reload\./);
      await sleep(1500);
      // Claude Code 2.1.354 notes a reload in its debug log only.
      const log = readFileSync(debugLog, "utf8"),
        reload = log.indexOf("hooks module translator@inline reloaded");
      assert.ok(reload > 0 && log.indexOf("turn.complete settled", reload) > 0, "The mod reloaded while the turn ran");
      assert.equal(screen().split("【中文】Answer across a reload.").length - 1, 1, "Drawn once");
      assert.equal(outputs("Answer across a reload.").length, 1, "Translated once, not once per copy of the mod");
      assert.ok(
        !history().some((text) => /Please check|The inserted prompt|The queued prompt/.test(text)),
        `Prompts recalled, edited, folded into a turn and queued are kept as typed: ${JSON.stringify(history())}`,
      );

      // A new process on the same session draws everything again from the journal.
      tm("kill-session", "-t", "t");
      await sleep(500);
      tm("new-session", "-d", "-s", "t", "-x", "150", "-y", "60", "-c", dir, command(["--resume", sessionId]));
      await waitScreen(/【中文】Answer across a reload\./);
      const resumed = await waitScreen(under("The queued prompt.", "排队的提示"));
      assert.match(resumed, under("The inserted prompt.", "插入的提示"));
      assert.match(resumed, /【中文】Saw both\./);
      // A restored session still maps its persisted English history to originals.
      for (let i = 0; i < 5; i++) {
        keys("Up");
        await sleep(350);
        if (/❯\s+请检查\s*\n/.test(draftScreen())) break;
      }
      assert.match(draftScreen(), /❯\s+请检查\s*\n/);
      tm("kill-session", "-t", "t");
      await sleep(500);
      tm("new-session", "-d", "-s", "t", "-x", "150", "-y", "60", "-c", dir, command(["--session-id", randomUUID()]));
      await waitScreen(/Translator · Input/);
      await sleep(400);
      for (let i = 0; i < 5; i++) {
        keys("Up");
        await sleep(350);
        if (/❯\s+请检查\s*\n/.test(draftScreen())) break;
      }
      assert.match(draftScreen(), /❯\s+请检查\s*\n/, "A new session restores originals from shared input history too");

      // Entries an earlier release saved in English get their originals in the
      // history file at the next start, so every Up press shows the Chinese.
      tm("kill-session", "-t", "t");
      await sleep(500);
      const legacy = (display) =>
        JSON.stringify({ display, pastedContents: {}, timestamp: Date.now(), project: dir, sessionId });
      appendFileSync(
        join(dir, "claude", "history.jsonl"),
        `${legacy("Please check.")}\n${legacy("The inserted prompt.")}\n`,
      );
      tm("new-session", "-d", "-s", "t", "-x", "150", "-y", "60", "-c", dir, command(["--session-id", randomUUID()]));
      await waitScreen(/Translator · Input/);
      for (let end = Date.now() + 10000; Date.now() < end && history().includes("Please check."); await sleep(200)) {}
      assert.deepEqual(history().slice(-2), ["请检查", "插入的提示"], "The history file holds the originals");
      const draft = async (pattern, message) => {
        for (const end = Date.now() + 5000; Date.now() < end && !pattern.test(draftScreen()); await sleep(100)) {}
        assert.match(draftScreen(), pattern, message);
      };
      keys("Up");
      await draft(/❯\s+插入的提示\s*\n/);
      keys("Up");
      await draft(/❯\s+请检查\s*\n/, "A second Up press in a row shows the original too");
    } finally {
      try {
        tm("kill-server");
      } catch {
        /* Already gone. */
      }
      if (socketPath) rmSync(socketPath, { force: true }); // tmux may leave its socket file behind.
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      if (process.env.KEEP_TRANSLATION_TEST !== "1" && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    }
  },
);
