import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { until } from "../../../scripts/pi/testkit/wait.mjs";
import { COMMAND_SPEC } from "../claude-code/hooks/settings.js";

const version = spawnSync("claude", ["--version"], { encoding: "utf8" });
const source = fileURLToPath(new URL("..", import.meta.url));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// SKILL.md's frontmatter: one `key: value` per line, a value JSON-quoted or bare.
function frontmatter(text) {
  const block = text.match(/^---\n([\s\S]*?)\n---\n/)?.[1];
  assert.ok(block, "SKILL.md starts with frontmatter");
  return Object.fromEntries(
    block.split("\n").map((line) => {
      const [, key, value] = line.match(/^([\w-]+): (.*)$/);
      return [key, value.startsWith('"') ? JSON.parse(value) : value];
    }),
  );
}

test("SKILL.md lists /translator as the mod registers it, for the person only", () => {
  assert.deepEqual(frontmatter(readFileSync(join(source, "claude-code", "SKILL.md"), "utf8")), {
    name: COMMAND_SPEC.name,
    description: COMMAND_SPEC.description,
    "argument-hint": COMMAND_SPEC.argumentHint,
    "disable-model-invocation": "true",
  });
  // Loaded as a plugin (--plugin-dir), Claude Code would read the file as the
  // plugin's own skill /translator:translator, aliased /translator, which takes
  // the name from the mod's registered command. The skills folder alone reads it.
  assert.deepEqual(
    JSON.parse(readFileSync(join(source, "claude-code", ".claude-plugin", "plugin.json"), "utf8")).skills,
    [],
  );
});

// Claude Code in the SDK's stream-json form, as the desktop app runs it, with the
// mod found through the skills folder as the installer links it, or loaded as a
// plugin from `pluginDir`.
function session(dir, env, args, { sessionId = randomUUID(), pluginDir } = {}) {
  const debugFile = join(dir, `debug-${randomUUID()}.log`);
  const loading = pluginDir ? ["--setting-sources", "", "--plugin-dir", pluginDir] : ["--setting-sources", "user"];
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
      ...args,
      ...loading,
      "--strict-mcp-config",
      "--mcp-config",
      '{"mcpServers":{}}',
      "--tools",
      "Skill",
      "--system-prompt",
      "You are the offline test fixture.",
      "--model",
      "claude-sonnet-4-6",
      "--debug-file",
      debugFile,
    ],
    { cwd: dir, env, stdio: ["pipe", "pipe", "pipe"] },
  );
  const events = [],
    waiters = [];
  let buffer = "",
    stderr = "",
    asks = 0;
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
  const write = (message) => child.stdin.write(JSON.stringify(message) + "\n");
  const control = async (request) => {
    const id = `app-${++asks}`;
    write({ type: "control_request", request_id: id, request });
    const { response } = await waitFor(
      (event) => event.type === "control_response" && event.response?.request_id === id,
      15000,
    );
    assert.equal(response.subtype, "success", `${request.subtype} failed: ${JSON.stringify(response)}`);
    return response.response;
  };
  const labels = (node, out = []) => {
    if (node?.type === "Button") out.push(node.props.label);
    for (const child of node?.children || []) labels(child, out);
    return out;
  };
  return {
    events,
    control,
    // A hook of the mod that failed is skipped, and the debug log says so.
    skippedHooks: () =>
      readFileSync(debugFile, "utf8")
        .split("\n")
        .filter((line) => /hook failed[^\n]*translator|translator: \S+ hook skipped/.test(line)),
    // The answer a prompt or command sent as a user message ends with.
    ask: async (text) => {
      write({
        type: "user",
        uuid: randomUUID(),
        session_id: sessionId,
        parent_tool_use_id: null,
        message: { role: "user", content: text },
      });
      return String((await waitFor((event) => event.type === "result")).result);
    },
    buttons: async () =>
      labels(
        (
          await control({
            subtype: "ui_render",
            surface: "desktop",
            client_id: "test-desktop",
            component: "AbovePrompt",
            instance_id: "above-prompt",
            props: { hasSurvey: false },
          })
        ).tree,
      ),
    async close() {
      child.stdin.end();
      await sleep(300);
      child.kill("SIGKILL");
    },
  };
}

// The desktop app lists a new session's slash commands from a short run of Claude
// Code with every hook off (`disableAllHooks`), where the mod never registers its
// command, and starts the session only when its first message is sent.
test(
  "real Claude, as the desktop app lists and starts a new session: /translator from SKILL.md, then settings and buttons without a model turn",
  {
    skip: version.status !== 0 && "Claude Code not installed",
    timeout: 90000,
  },
  async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "translator-skill-")));
    for (const part of ["pi", "shared", "claude-code"]) {
      cpSync(join(source, part), join(dir, "translator", part), {
        recursive: true,
        filter: (path) => !/\.claude-plugin\/types\/claude-code/.test(path),
      });
    }
    cpSync(join(source, "package.json"), join(dir, "translator", "package.json"));
    mkdirSync(join(dir, "claude", "skills", "fixture-skill"), { recursive: true });
    symlinkSync(join(dir, "translator", "claude-code"), join(dir, "claude", "skills", "translator"), "dir");
    // A skill the model may use, so the listing that leaves /translator out is there.
    writeFileSync(
      join(dir, "claude", "skills", "fixture-skill", "SKILL.md"),
      "---\nname: fixture-skill\ndescription: Fixture skill offered to the model.\n---\nFixture.\n",
    );
    const configPath = join(dir, "translator.json");
    writeFileSync(
      configPath,
      JSON.stringify({ enabled: true, appendLanguageInstruction: true, outputEnabled: false, timeoutMs: 8000 }),
    );
    const requests = [];
    const server = createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      if (!req.url.includes("/messages") || req.url.includes("count_tokens")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ input_tokens: 20 }));
      }
      const input = JSON.parse(body);
      requests.push(input);
      const usage = { input_tokens: 20, output_tokens: 4, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
      const message = {
        id: `msg_${randomUUID().replaceAll("-", "")}`,
        type: "message",
        role: "assistant",
        model: input.model,
        content: [{ type: "text", text: "Result ready." }],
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
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Result ready." } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage },
        { type: "message_stop" },
      ];
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""));
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    // A parent session started with --bare or --safe-mode would hand these down.
    const { CLAUDE_CODE_SIMPLE: _simple, CLAUDE_CODE_SAFE_MODE: _safeMode, ...inherited } = process.env;
    const env = {
      ...inherited,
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
      CLAUDE_CODE_PLUGIN_DIRS: "",
      TRANSLATOR_CONFIG: configPath,
      TRANSLATOR_PI: "/no-pi-on-this-machine",
      TRANSLATOR_DISABLE: "0",
      TRANSLATOR_NO_PERSIST: "0",
    };
    let app;
    try {
      // The menu of a session that has not started: SKILL.md alone lists /translator.
      app = session(dir, env, ["--settings", JSON.stringify({ disableAllHooks: true })]);
      const { commands } = await app.control({ subtype: "initialize" });
      const listed = commands.filter((command) => command.name.includes("translator"));
      assert.equal(listed.length, 1, `One menu entry: ${JSON.stringify(listed)}; artifacts: ${dir}`);
      assert.equal(listed[0].name, COMMAND_SPEC.name);
      assert.ok(listed[0].description.startsWith(COMMAND_SPEC.description), listed[0].description);
      assert.equal(listed[0].argumentHint, COMMAND_SPEC.argumentHint);
      await app.close();

      // Chosen from that menu, /translator is the first message: the session starts,
      // the mod answers it and the button row shows the file's settings.
      app = session(dir, env, []);
      await app.control({
        subtype: "ui_attach",
        surface: "desktop",
        client_id: "test-desktop",
        viewport: { columns: 120, rows: 40, isFullscreen: true },
      });
      assert.match(await app.ask("/translator"), /Translator settings opened\./);
      assert.ok(
        app.events.some((event) => event.subtype === "ui_panes" && event.shown_id === "translation-settings"),
        `The settings pane is shown; artifacts: ${dir}`,
      );
      assert.deepEqual(await app.buttons(), ["Input: ON", "Instruction: ON", "Output: OFF"]);
      assert.match(await app.ask("/translator instruction off"), /Translator: Input ON · Instruction OFF · Output OFF/);
      // Claude can acknowledge the command before the desktop has redrawn the previous row.
      const changed = await until(async () => {
        const buttons = await app.buttons();
        return buttons[1] !== "Instruction: ON" && buttons;
      }, "the desktop to show the changed Instruction switch");
      assert.deepEqual(changed, ["Input: ON", "Instruction: OFF", "Output: OFF"]);
      assert.equal(requests.length, 0, "Neither command reached a model");
      assert.deepEqual(app.skippedHooks(), [], "The refused registration skips no hook of the mod");

      // The skill is the person's command only: never offered to the model.
      await app.ask("Hello.");
      const main = requests.filter((request) => JSON.stringify(request.system).includes("offline test fixture"));
      assert.equal(main.length, 1, `One main request; artifacts: ${dir}`);
      assert.match(JSON.stringify(main[0]), /Fixture skill offered to the model\./);
      assert.ok(!JSON.stringify(main[0]).includes(COMMAND_SPEC.description), "/translator is not listed for the model");
      await app.close();

      // Loaded as a plugin, the manifest's "skills": [] keeps SKILL.md out: the mod's
      // own /translator is the only entry, and it answers without a model turn.
      app = session(dir, env, [], { pluginDir: join(dir, "translator", "claude-code") });
      const plugin = (await app.control({ subtype: "initialize" })).commands.filter((command) =>
        command.name.includes("translator"),
      );
      assert.deepEqual(
        plugin.map((command) => command.name),
        [COMMAND_SPEC.name],
        `--plugin-dir entries: ${JSON.stringify(plugin)}`,
      );
      assert.equal(plugin[0].description, COMMAND_SPEC.description);
      assert.match(await app.ask("/translator status"), /Translator: Input ON · Instruction ON · Output OFF/);
      assert.equal(requests.length, 1, "Only the earlier prompt reached a model");
      assert.deepEqual(app.skippedHooks(), []);
    } finally {
      await app?.close();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      if (process.env.KEEP_TRANSLATION_TEST !== "1") rmSync(dir, { recursive: true, force: true });
    }
  },
);
