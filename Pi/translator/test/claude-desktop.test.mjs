import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
      const { content: parts } = input.messages[0];
      const text =
        typeof parts === "string"
          ? parts
          : parts
              .filter((part) => part.type === "text")
              .map((part) => part.text)
              .join("\n");
      const translated = system.includes("response translator")
        ? `【中文】${text}`
        : text.replace("插入的提示", "The inserted prompt.").replace("请检查", "Please check.");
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
        : [
            ...(step.thinking ? [{ type: "thinking", thinking: step.thinking, signature: "fixture-signature" }] : []),
            { type: "text", text: step.text },
          ];
    } else content = [{ type: "text", text: "Fixture side reply." }];
    const usage = { input_tokens: 20, output_tokens: 4, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    const stop = content.some((block) => block.type === "tool_use") ? "tool_use" : "end_turn";
    const message = {
      id: `msg_${randomUUID().replaceAll("-", "")}`,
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
    const deltas = {
      text: (b) => [{ type: "text_delta", text: b.text }],
      tool_use: (b) => [{ type: "input_json_delta", partial_json: JSON.stringify(b.input) }],
      thinking: (b) => [
        { type: "thinking_delta", thinking: b.thinking },
        { type: "signature_delta", signature: b.signature },
      ],
    };
    const starts = {
      text: () => ({ type: "text", text: "" }),
      thinking: () => ({ type: "thinking", thinking: "" }),
      tool_use: (b) => ({ type: "tool_use", id: b.id, name: b.name, input: {} }),
    };
    const events = [
      { type: "message_start", message: { ...message, content: [], stop_reason: null } },
      ...content.flatMap((block, index) => [
        { type: "content_block_start", index, content_block: starts[block.type](block) },
        ...deltas[block.type](block).map((delta) => ({ type: "content_block_delta", index, delta })),
        { type: "content_block_stop", index },
      ]),
      { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage },
      { type: "message_stop" },
    ];
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { script, requests, server, url: `http://127.0.0.1:${server.address().port}` };
}

// A headless session in the SDK's form, as Claude Code Desktop runs it: the app
// attaches as the `desktop` surface and asks the session to draw each row it
// shows (ui_render), under the ids it keeps for them.
function session(dir, env, sessionId, args) {
  const child = spawn(
    "claude",
    [
      "-p",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
      ...args,
      "--plugin-dir",
      join(dir, "translator", "claude-code"),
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
      join(dir, `debug-${randomUUID()}.log`),
    ],
    { cwd: dir, env, stdio: ["pipe", "pipe", "pipe"] },
  );
  const waiters = [];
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
    const id = `desktop-${++asks}`;
    write({ type: "control_request", request_id: id, request });
    const { response } = await waitFor(
      (event) => event.type === "control_response" && event.response?.request_id === id,
      15000,
    );
    assert.equal(response.subtype, "success", `${request.subtype} failed: ${JSON.stringify(response)}`);
    return response.response;
  };
  const texts = (node, out = []) => {
    if (typeof node === "string") out.push(node);
    else if (node?.type === "Markdown") out.push(node.props.text);
    else for (const child of node?.children || []) texts(child, out);
    return out;
  };
  return {
    // The id the app sends a prompt with, as it does.
    send: (text, uuid = randomUUID()) => {
      write({
        type: "user",
        uuid,
        session_id: sessionId,
        parent_tool_use_id: null,
        message: { role: "user", content: text },
      });
      return uuid;
    },
    result: (text) => waitFor((event) => event.type === "result" && String(event.result).includes(text)),
    attach: () => control({ subtype: "ui_attach", surface: "desktop", client_id: "test-desktop" }),
    // The row's text as the app draws it in its own bubble, and the mod's lines under it.
    render: async (component, instance_id, props) => {
      const drawn = await control({
        subtype: "ui_render",
        surface: "desktop",
        client_id: "test-desktop",
        component,
        instance_id,
        props,
      });
      return { text: drawn.props.text, lines: texts(drawn.tree) };
    },
    async close() {
      child.stdin.end();
      await sleep(300);
      child.kill("SIGKILL");
    },
  };
}
// A row's display can follow the row by a moment: the app asks again when the
// session says its drawing changed. This asks until it is there.
async function eventually(ask, ok) {
  let drawn;
  for (let tries = 0; tries < 40; tries++) {
    drawn = await ask();
    if (ok(drawn)) return drawn;
    await sleep(250);
  }
  return drawn;
}

test(
  "real Claude, drawn as the desktop app draws: English prompt rows, Chinese answers and mid-turn originals, live and resumed",
  {
    skip: version.status !== 0 && "Claude Code not installed",
    timeout: 150000,
  },
  async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "translator-desktop-")));
    for (const part of ["pi", "shared", "claude-code"]) {
      cpSync(join(source, part), join(dir, "translator", part), {
        recursive: true,
        filter: (path) => !/\.claude-plugin\/types\/claude-code/.test(path),
      });
    }
    cpSync(join(source, "package.json"), join(dir, "translator", "package.json"));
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
      TRANSLATOR_CONFIG: configPath,
      TRANSLATOR_PI: "/no-pi-on-this-machine",
      TRANSLATOR_DISABLE: "0",
      TRANSLATOR_NO_PERSIST: "0",
    };
    const transcript = () => {
      for (const workspace of readdirSync(join(dir, "claude", "projects"))) {
        const path = join(dir, "claude", "projects", workspace, `${sessionId}.jsonl`);
        if (existsSync(path)) return readRecords(path);
      }
      return [];
    };
    const answerOf = (text) =>
      transcript().findLast((row) => row.type === "assistant" && JSON.stringify(row.message.content).includes(text));
    const input = "Translator · Input · original · display only",
      output = "Translator · Output · display only";
    let app = session(dir, env, sessionId, ["--session-id", sessionId]);
    try {
      await app.attach();
      const first = app.send("请检查");
      await app.result("Result ready.");
      // The app draws a prompt it sent from its own copy, the Chinese: the row gets
      // the English the model read, and the original is drawn under it once.
      const prompt = await eventually(
        () => app.render("UserMessage", first, { text: "请检查", origin: { kind: "sdk" }, isExpanded: true }),
        (drawn) => drawn.lines.includes(input),
      );
      assert.equal(prompt.text, "Please check.", `The app's row shows the English; artifacts: ${dir}`);
      assert.deepEqual(
        prompt.lines.filter((line) => line === "请检查"),
        ["请检查"],
      );
      // It names an answer's text block `<API message id>-t<n>`.
      const result = answerOf("Result ready.");
      const answer = await eventually(
        () =>
          app.render("AssistantMessage", `${result.message.id}-t0`, { text: "Result ready.", isFirstOfReply: true }),
        (drawn) => drawn.lines.includes("【中文】Result ready."),
      );
      assert.ok(answer.lines.includes(output), `The Chinese answer is drawn under the app's block; artifacts: ${dir}`);
      assert.ok(answer.lines.includes("【中文】Result ready."));

      // Typed while a turn runs, at a tool boundary: folded into that turn, and drawn
      // by the app under the id it sent it with. That turn's answer thinks first.
      f.script.push({ delay: 2500, read: notes }, { thinking: "Both prompts arrived.", text: "Saw both." });
      app.send("请检查");
      await sleep(800);
      const inserted = app.send("插入的提示");
      await app.result("Saw both.");
      const folded = transcript().find(
        (row) => row.attachment?.type === "queued_command" && row.attachment.source_uuid === inserted,
      );
      assert.ok(folded, "The app's id for a folded prompt is the queued_command's source_uuid");
      assert.deepEqual(
        f.requests.filter((body) => /\p{Script=Han}/u.test(body)),
        [],
        "No main-model request carries the Chinese",
      );
      // Like a prompt row, the stored queued_command holds the English the model read.
      assert.equal(folded.attachment.prompt, "The inserted prompt.");
      assert.match(JSON.stringify(folded.rendered), /The inserted prompt\./);
      const original = await eventually(
        () =>
          app.render("UserMessage", inserted, {
            text: "The inserted prompt.",
            origin: { kind: "sdk" },
            isExpanded: true,
          }),
        (drawn) => drawn.lines.includes("插入的提示"),
      );
      assert.ok(
        original.lines.includes("插入的提示"),
        `The original is drawn under the app's mid-turn row; artifacts: ${dir}`,
      );
      assert.equal(original.text, "The inserted prompt.");
      // Drawn from the app's own copy of what it sent, the row gets the English too.
      const own = await app.render("UserMessage", inserted, {
        text: "插入的提示",
        origin: { kind: "sdk" },
        isExpanded: true,
      });
      assert.equal(own.text, "The inserted prompt.");
      assert.deepEqual(
        own.lines.filter((line) => line === "插入的提示"),
        ["插入的提示"],
      );
      const saw = answerOf("Saw both.");
      assert.deepEqual(
        transcript()
          .filter((row) => row.message?.id === saw.message.id)
          .map((row) => row.message.content.map((block) => block.type).join()),
        ["thinking", "text"],
        "The answer's message is stored as a thinking row and a text row",
      );
      const late = await eventually(
        () => app.render("AssistantMessage", `${saw.message.id}-t0`, { text: "Saw both.", isFirstOfReply: true }),
        (drawn) => drawn.lines.includes("【中文】Saw both."),
      );
      assert.ok(late.lines.includes("【中文】Saw both."), `artifacts: ${dir}`);
      // A block the reply row's text is not in never draws its answer.
      const other = await app.render("AssistantMessage", `${saw.message.id}-t1`, {
        text: "Another block.",
        isFirstOfReply: false,
      });
      assert.ok(!other.lines.includes(output));
      await app.close();

      // Reopened later, the app attaches to a resumed session: the journal's rows
      // get the app's ids when it first asks for one.
      app = session(dir, env, sessionId, ["--resume", sessionId]);
      const resumed = await eventually(
        () =>
          app.render("AssistantMessage", `${result.message.id}-t0`, { text: "Result ready.", isFirstOfReply: true }),
        (drawn) => drawn.lines.includes("【中文】Result ready."),
      );
      assert.ok(
        resumed.lines.includes("【中文】Result ready."),
        `Resumed: the Chinese answer under the app's block; artifacts: ${dir}`,
      );
      const again = await eventually(
        () =>
          app.render("UserMessage", inserted, {
            text: "The inserted prompt.",
            origin: { kind: "sdk" },
            isExpanded: true,
          }),
        (drawn) => drawn.lines.includes("插入的提示"),
      );
      assert.ok(
        again.lines.includes("插入的提示"),
        `Resumed: the original under the app's mid-turn row; artifacts: ${dir}`,
      );
      // Read back from the transcript, the prompt row already shows the English.
      const row = await app.render("UserMessage", first, {
        text: "Please check.",
        origin: { kind: "sdk" },
        isExpanded: true,
      });
      assert.equal(row.text, "Please check.");
      assert.ok(row.lines.includes("请检查"));
    } finally {
      await app.close();
      f.server.closeAllConnections();
      await new Promise((resolve) => f.server.close(resolve));
      if (process.env.KEEP_TRANSLATION_TEST !== "1") rmSync(dir, { recursive: true, force: true });
    }
  },
);

// A long step can keep the engine from writing a folded row to the transcript for
// minutes, so the id the app draws a mid-turn prompt under cannot be read from
// it in time. The original is drawn under that row as soon as the prompt is
// folded in, while the turn's next, long step still runs.
test(
  "real Claude, drawn as the desktop app draws: a prompt folded into a long turn shows its original before the turn ends",
  {
    skip: version.status !== 0 && "Claude Code not installed",
    timeout: 90000,
  },
  async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "translator-desktop-long-")));
    for (const part of ["pi", "shared", "claude-code"]) {
      cpSync(join(source, part), join(dir, "translator", part), {
        recursive: true,
        filter: (path) => !/\.claude-plugin\/types\/claude-code/.test(path),
      });
    }
    cpSync(join(source, "package.json"), join(dir, "translator", "package.json"));
    const configPath = join(dir, "translator.json");
    writeFileSync(configPath, JSON.stringify({ enabled: true, outputEnabled: false, timeoutMs: 8000 }));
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
      TRANSLATOR_CONFIG: configPath,
      TRANSLATOR_PI: "/no-pi-on-this-machine",
      TRANSLATOR_DISABLE: "0",
      TRANSLATOR_NO_PERSIST: "0",
    };
    const input = "Translator · Input · original · display only";
    const app = session(dir, env, sessionId, ["--session-id", sessionId]);
    try {
      await app.attach();
      // The prompt is folded in after the first tool step; the next step then holds
      // the turn for eight seconds.
      f.script.push({ delay: 2500, read: notes }, { delay: 8000, read: notes }, { text: "Long done." });
      let ended = false;
      const done = app.result("Long done.").then(() => {
        ended = true;
      });
      app.send("请检查");
      await sleep(800);
      const inserted = app.send("插入的提示");
      const drawn = await eventually(
        () =>
          app.render("UserMessage", inserted, {
            text: "The inserted prompt.",
            origin: { kind: "sdk" },
            isExpanded: true,
          }),
        (row) => row.lines.includes(input) || ended,
      );
      assert.ok(
        drawn.lines.includes("插入的提示"),
        `The original is drawn under the app's row before the turn ends; artifacts: ${dir}`,
      );
      assert.equal(ended, false, "Drawn while the long step still runs");
      assert.equal(drawn.text, "The inserted prompt.");
      await done;
      const after = await app.render("UserMessage", inserted, {
        text: "The inserted prompt.",
        origin: { kind: "sdk" },
        isExpanded: true,
      });
      assert.deepEqual(
        after.lines.filter((line) => line === "插入的提示"),
        ["插入的提示"],
        "Still drawn once after the turn",
      );
    } finally {
      await app.close();
      f.server.closeAllConnections();
      await new Promise((resolve) => f.server.close(resolve));
      if (process.env.KEEP_TRANSLATION_TEST !== "1") rmSync(dir, { recursive: true, force: true });
    }
  },
);
