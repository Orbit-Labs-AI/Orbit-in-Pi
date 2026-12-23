import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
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
const textOf = (blocks) =>
  typeof blocks === "string"
    ? blocks
    : (blocks ?? [])
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join("\n");
const lines = (node) =>
  typeof node === "string"
    ? [node]
    : node?.type === "Markdown"
      ? [node.props.text]
      : (node?.children ?? []).flatMap(lines);
const englishTask = "Inspect the beta report in ./src/组件Panel.vue without edits.";
const chinesePreview = "检查乙报告文件 ./src/组件Panel.vue，不要修改。";
const humanEnglish = "Run the two fixture agents, then ask which next step to take.";
const humanChinese = "请运行两个测试代理，然后询问下一步。";
const followChinese = "请复核报告，不要修改。";
const followEnglish = "Recheck the report without edits.";

// Real engine, dummy authentication, localhost-only responses. Neither a child
// agent nor a translation can escape the fixture to a paid model endpoint.
async function fixture(background, selection) {
  const requests = [],
    translations = [],
    children = [],
    controls = {};
  let mainStep = 0;
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (!req.url.includes("/messages") || req.url.includes("count_tokens")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ input_tokens: 20 }));
    }
    const input = JSON.parse(body),
      system = JSON.stringify(input.system);
    let content;
    if (system.includes("prompt translator") || system.includes("response translator")) {
      const text = textOf(input.messages[0].content);
      const output = system.includes("response translator");
      translations.push({ text, output, model: input.model });
      assert.equal(input.messages.length, 1, "Isolated translation has one source, no conversation");
      assert.ok(!input.tools?.length);
      const failure = controls.failures?.[output ? "output" : "input"]?.shift();
      if (failure === "http400") {
        res.writeHead(400, { "Content-Type": "application/json" });
        return res.end(
          JSON.stringify({
            type: "error",
            error: { type: "invalid_request_error", message: "Offline fixture response failure" },
          }),
        );
      }
      if (failure === "transport") (controls.transportModels ??= new Set()).add(`${output}:${input.model}`);
      if (controls.transportModels?.has(`${output}:${input.model}`)) return req.socket.destroy();
      if (failure === "timeout") await sleep(1000);
      if (output) await controls.outputGate;
      const translated = system.includes("response translator")
        ? text.startsWith("Inspect the beta report in ")
          ? text.replace("Inspect the beta report in ", "检查乙报告文件 ").replace(" without edits.", "，不要修改。")
          : `【译文】${text}`
        : text
            .replace("请检查甲报告", "Please check the alpha report")
            .replace(humanChinese, humanEnglish)
            .replace(followChinese, followEnglish);
      content =
        failure === "empty-reply"
          ? []
          : [
              {
                type: "text",
                text:
                  failure === "truncated"
                    ? "Partial reply"
                    : (failure === "empty" ? "" : translated) +
                      "\n" +
                      system.match(/__TRANSLATION_END_[a-f0-9]{32}__/)[0],
              },
            ];
    } else if (system.includes("offline-child-fixture")) {
      children.push(input);
      const text = JSON.stringify(input.messages);
      content = [
        {
          type: "text",
          text: text.includes(followEnglish)
            ? "Follow-up report is ready."
            : text.includes("alpha report")
              ? "Alpha report is ready."
              : "Beta report is ready.",
        },
      ];
    } else if (system.includes("offline-main-fixture")) {
      requests.push(input);
      if (controls.simple) content = [{ type: "text", text: controls.simpleAnswer ?? "The fixture answer is ready." }];
      else if (controls.followAgain) {
        content = [
          {
            type: "tool_use",
            id: "toolu_follow_again",
            name: "SendMessage",
            input: { to: controls.followAgain.to, message: controls.followAgain.text },
          },
        ];
        delete controls.followAgain;
      } else if (mainStep >= 4 && JSON.stringify(input.messages.at(-1)).includes("<task-notification>")) {
        content = [{ type: "text", text: "已收到子代理报告。" }]; // A host-created notification turn needs no display request.
      } else if (selection)
        content =
          mainStep++ === 0
            ? [
                { type: "text", text: "The fixture plan is ready for approval." },
                {
                  type: "tool_use",
                  id: "toolu_plan",
                  name: selection,
                  input:
                    selection === "ExitPlanMode"
                      ? {}
                      : {
                          questions: [
                            {
                              header: "Next step",
                              question: "What should happen next?",
                              multiSelect: false,
                              options: [
                                { label: "Review", description: "Review the plan." },
                                { label: "Stop", description: "Keep files unchanged." },
                              ],
                            },
                          ],
                        },
                },
              ]
            : [{ type: "text", text: "The selection is complete." }];
      else if (mainStep++ === 0)
        content = [
          {
            type: "tool_use",
            id: "toolu_alpha",
            name: "Agent",
            input: {
              description: "Check alpha",
              subagent_type: "fixture-child",
              prompt: "请检查甲报告",
              run_in_background: background,
            },
          },
          {
            type: "tool_use",
            id: "toolu_beta",
            name: "Agent",
            input: {
              description: "Check beta",
              subagent_type: "fixture-child",
              prompt: englishTask,
              run_in_background: background,
            },
          },
        ];
      else if (mainStep === 2)
        content = [
          { type: "text", text: "Both reports are ready. Choose a next step." },
          {
            type: "tool_use",
            id: "toolu_choice",
            name: "AskUserQuestion",
            input: {
              questions: [
                {
                  header: "Next step",
                  question: "What should happen next?",
                  multiSelect: false,
                  options: [
                    { label: "Review", description: "Review both reports." },
                    { label: "Stop", description: "Keep all files unchanged." },
                  ],
                },
              ],
            },
          },
        ];
      else if (mainStep === 3 && controls.followUp)
        content = [
          {
            type: "tool_use",
            id: "toolu_follow",
            name: "SendMessage",
            input: { to: controls.followUp.to, message: controls.followUp.text },
          },
        ];
      else content = [{ type: "text", text: "The selection is complete." }];
    } else content = [{ type: "text", text: "Fixture side reply." }];
    const usage = { input_tokens: 20, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    const stop_reason = content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn";
    const message = {
      id: `msg_${randomUUID().replaceAll("-", "")}`,
      role: "assistant",
      type: "message",
      model: input.model,
      content,
      stop_reason,
      stop_sequence: null,
      usage,
    };
    if (!input.stream) {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify(message));
    }
    const events = [
      { type: "message_start", message: { ...message, content: [], stop_reason: null } },
      ...content.flatMap((block, index) => [
        {
          type: "content_block_start",
          index,
          content_block: block.type === "text" ? { type: "text", text: "" } : { ...block, input: {} },
        },
        {
          type: "content_block_delta",
          index,
          delta:
            block.type === "text"
              ? { type: "text_delta", text: block.text }
              : { type: "input_json_delta", partial_json: JSON.stringify(block.input) },
        },
        { type: "content_block_stop", index },
      ]),
      { type: "message_delta", delta: { stop_reason, stop_sequence: null }, usage },
      { type: "message_stop" },
    ];
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, requests, translations, children, controls, url: `http://127.0.0.1:${server.address().port}` };
}

function session(dir, env, id, args = []) {
  const events = [],
    waiters = [],
    approvals = [];
  const child = spawn(
    "claude",
    [
      "-p",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
      "--plugin-dir",
      join(dir, "translator", "claude-code"),
      "--setting-sources",
      "",
      "--strict-mcp-config",
      "--mcp-config",
      '{"mcpServers":{}}',
      "--tools",
      "Agent,AskUserQuestion,SendMessage,ExitPlanMode",
      "--permission-mode",
      "default",
      "--permission-prompt-tool",
      "stdio",
      "--agents",
      JSON.stringify({
        "fixture-child": {
          description: "Synthetic child for offline testing",
          prompt: "You are the offline-child-fixture.",
          tools: [],
          model: "inherit",
        },
      }),
      "--system-prompt",
      "You are the offline-main-fixture.",
      "--model",
      "claude-sonnet-4-6",
      "--debug-file",
      join(dir, "debug.log"),
      ...args,
    ],
    { cwd: dir, env, stdio: ["pipe", "pipe", "pipe"] },
  );
  let buffer = "",
    stderr = "",
    asks = 0;
  const write = (message) => child.stdin.write(JSON.stringify(message) + "\n");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    for (let at; (at = buffer.indexOf("\n")) >= 0; buffer = buffer.slice(at + 1)) {
      let event;
      try {
        event = JSON.parse(buffer.slice(0, at));
      } catch {
        continue;
      }
      events.push(event);
      if (event.type === "control_request" && event.request.subtype === "can_use_tool") {
        approvals.push(event);
        // Simulate approval only for our two tool-less synthetic children. The
        // question stays pending until the test explicitly chooses its answer.
        if (event.request.tool_name === "Agent" && event.request.input.subagent_type === "fixture-child") {
          write({
            type: "control_response",
            response: {
              subtype: "success",
              request_id: event.request_id,
              response: { behavior: "allow", updatedInput: event.request.input },
            },
          });
        }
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
  const waitFor = (predicate, ms = 30000) => {
    const found = events.find(predicate);
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const waiter = { test: predicate, resolve };
      waiters.push(waiter);
      setTimeout(() => {
        const at = waiters.indexOf(waiter);
        if (at >= 0) {
          waiters.splice(at, 1);
          reject(new Error(`Timed out (${dir}); ${stderr.slice(-800)}`));
        }
      }, ms).unref();
    });
  };
  const control = async (request) => {
    const request_id = `tasks-${++asks}`;
    write({ type: "control_request", request_id, request });
    const { response } = await waitFor((e) => e.type === "control_response" && e.response.request_id === request_id);
    assert.equal(response.subtype, "success", JSON.stringify(response));
    return response.response;
  };
  return {
    events,
    approvals,
    waitFor,
    send: (text) => {
      const uuid = randomUUID();
      write({ type: "user", uuid, session_id: id, parent_tool_use_id: null, message: { role: "user", content: text } });
      return uuid;
    },
    attach: () => control({ subtype: "ui_attach", surface: "desktop", client_id: "tasks-fixture" }),
    render: async (component, instance_id, props) =>
      control({ subtype: "ui_render", surface: "desktop", client_id: "tasks-fixture", component, instance_id, props }),
    interrupt: () => control({ subtype: "interrupt" }),
    approve: (event, updatedInput = { ...event.request.input, answers: { "What should happen next?": "Review" } }) =>
      write({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: event.request_id,
          response: {
            behavior: "allow",
            updatedInput,
          },
        },
      }),
    async close() {
      child.stdin.end();
      await sleep(200);
      child.kill("SIGKILL");
    },
  };
}
async function eventually(ask, check) {
  let value;
  for (let i = 0; i < 80; i++) {
    value = await ask();
    if (check(value)) return value;
    await sleep(100);
  }
  assert.ok(check(value), JSON.stringify(value));
  return value;
}

for (const failure of ["http400", "empty", "empty-reply", "truncated", "transport", "timeout"])
  test(
    `real Claude: ${failure} uses one plugin retry in each direction`,
    {
      skip: version.status !== 0 && "Claude Code not installed",
      timeout: 45000,
    },
    async () => {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), "translator-retry-"))),
        id = randomUUID();
      for (const part of ["pi", "shared", "claude-code"])
        cpSync(join(source, part), join(dir, "translator", part), {
          recursive: true,
          filter: (p) => !p.includes("/.claude-plugin/types/"),
        });
      cpSync(join(source, "package.json"), join(dir, "translator", "package.json"));
      const config = join(dir, "config.json");
      writeFileSync(
        config,
        JSON.stringify({
          enabled: true,
          outputEnabled: true,
          timeoutMs: failure === "timeout" ? 500 : 5000,
          cacheEnabled: false,
        }),
      );
      const f = await fixture(false);
      f.controls.simple = true;
      f.controls.failures = { input: [failure], output: [failure] };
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
        TRANSLATOR_CONFIG: config,
        TRANSLATOR_PI: "/no-pi",
        TRANSLATOR_DISABLE: "0",
        TRANSLATOR_NO_PERSIST: "0",
      };
      const journal = () => readRecords(join(dir, "claude-sessions", `${id}.jsonl`));
      const app = session(dir, env, id, ["--session-id", id]);
      try {
        await app.attach();
        app.send(humanChinese);
        await app.waitFor((e) => e.type === "result" && e.result === "The fixture answer is ready.");
        await eventually(journal, (rows) => rows.filter((r) => r.status === "translated").length === 2);
        assert.equal(f.requests.length, 1);
        for (const output of [false, true]) {
          const requests = f.translations.filter((r) => r.output === output);
          assert.equal(
            requests.length,
            failure === "transport" ? 4 : 2,
            "Exact HTTP count: Claude owns two extra transport attempts before the plugin fallback",
          );
          if (failure === "transport")
            assert.deepEqual(
              requests.slice(0, 3).map((r) => r.model),
              Array(3).fill(requests[0].model),
            );
          assert.equal(requests[0].text, requests.at(-1).text, "The retry has the same masked source");
          assert.notEqual(
            requests[0].model,
            requests.at(-1).model,
            "The existing family fallback supplies the single plugin retry",
          );
        }
        f.controls.transportModels?.clear();
        app.send("Continue without adding a task.");
        await eventually(
          () => f.requests.length,
          (n) => n === 2,
        );
        assert.ok(f.requests.every((r) => !JSON.stringify(r.messages).includes(humanChinese)));
        assert.ok(
          f.requests.every((r) => !/【译文】|Translator ·/.test(JSON.stringify(r.messages))),
          "Display originals/translations never enter model context",
        );
        assert.ok(
          JSON.stringify(f.requests[1].messages).includes("The fixture answer is ready."),
          "Original output remains in model context",
        );
        await eventually(journal, (rows) => rows.filter((r) => r.status === "translated").length === 3);
        assert.equal(
          f.translations.length,
          failure === "transport" ? 9 : 5,
          "The subsequent output succeeds with one request",
        );
      } finally {
        await app.close();
        f.server.closeAllConnections();
        await new Promise((resolve) => f.server.close(resolve));
        if (process.env.KEEP_TRANSLATION_TEST === "1") console.error(`Synthetic retry artifacts: ${dir}`);
        else rmSync(dir, { recursive: true, force: true });
      }
    },
  );

for (const backend of ["native", "pi"])
  for (const interrupt of [false, true])
    test(
      `real Claude ${backend}: headless completed output persists without ui_attach (interrupt=${interrupt})`,
      {
        skip: version.status !== 0 && "Claude Code not installed",
        timeout: 45000,
      },
      async () => {
        const dir = realpathSync(mkdtempSync(join(tmpdir(), "translator-headless-"))),
          id = randomUUID();
        for (const part of ["pi", "shared", "claude-code"])
          cpSync(join(source, part), join(dir, "translator", part), {
            recursive: true,
            filter: (p) => !p.includes("/.claude-plugin/types/"),
          });
        cpSync(join(source, "package.json"), join(dir, "translator", "package.json"));
        const config = join(dir, "config.json");
        writeFileSync(
          config,
          JSON.stringify({ enabled: true, outputEnabled: true, cacheEnabled: false, claudeBackend: backend }),
        );
        const fakePi = join(dir, "fake-pi.mjs"),
          piRequests = join(dir, "pi-requests.jsonl"),
          gate = join(dir, "release-output");
        writeFileSync(
          fakePi,
          `#!/usr/bin/env node
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
const flags = process.argv.slice(2), source = readFileSync(0, 'utf8');
for (const flag of ['--no-session', '--no-extensions', '--no-tools', '--no-context-files', '--no-approve']) assert.ok(flags.includes(flag));
assert.equal(flags[flags.indexOf('--append-system-prompt') + 1], '');
assert.equal(process.env.TRANSLATOR_DISABLE, '1');
assert.ok(flags.some((flag) => flag.includes('response translator')));
appendFileSync(${JSON.stringify(piRequests)}, JSON.stringify({ text: source, output: true }) + '\\n');
while (!existsSync(${JSON.stringify(gate)})) await sleep(20);
console.log(JSON.stringify({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: '【译文】' + source }] } }));
`,
          { mode: 0o755 },
        );
        const f = await fixture(false);
        f.controls.simple = true;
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
          TRANSLATOR_CONFIG: config,
          TRANSLATOR_PI: backend === "pi" ? fakePi : "/no-pi",
          TRANSLATOR_DISABLE: "0",
          TRANSLATOR_NO_PERSIST: "0",
        };
        const translations = () => (backend === "native" ? f.translations : readRecords(piRequests));
        const journal = () => readRecords(join(dir, "claude-sessions", `${id}.jsonl`));
        const transcript = () => {
          const root = join(dir, "claude", "projects");
          return (existsSync(root) ? readdirSync(root) : []).flatMap((workspace) =>
            readRecords(join(root, workspace, `${id}.jsonl`)),
          );
        };
        const app = session(dir, env, id, ["--session-id", id]);
        const original = "The fixture answer is ready.",
          translated = `【译文】${original}`;
        let release;
        f.controls.outputGate = new Promise((resolve) => {
          release = () => {
            writeFileSync(gate, "release");
            resolve();
          };
        });
        try {
          // Deliberately never attach/render: this is an ordinary SDK/stream-json run,
          // not a desktop session disguised as headless.
          app.send("Provide the fixture answer without running any tools.");
          await app.waitFor((e) => e.type === "assistant" && textOf(e.message.content) === original);
          await eventually(translations, (rows) => rows.length === 1);
          assert.ok(journal().some((r) => r.status === "started" && r.direction === "output"));
          assert.equal(
            app.events.some((e) => e.type === "result"),
            false,
            "An uninterrupted headless turn waits for its display notice",
          );
          if (interrupt) {
            await app.interrupt();
            await app.waitFor((e) => e.type === "result");
            f.controls.simpleAnswer = "已完成下一步。";
            app.send("Continue after the completed answer, without adding tools.");
            assert.equal(
              journal().some((r) => r.status === "translated"),
              false,
              "The interrupted step released its wait before the translation finished",
            );
          }
          release();
          const rows = await eventually(journal, (records) =>
            records.some((r) => r.status === "translated" && r.original === original),
          );
          assert.equal(rows.filter((r) => r.status === "translated" && r.original === original).length, 1);
          assert.equal(rows.find((r) => r.status === "translated").translated, translated);
          if (!interrupt) {
            await app.waitFor((e) => e.type === "result" && e.result === original);
            await eventually(transcript, (records) =>
              records.some((r) => r.type === "system" && JSON.stringify(r).includes(translated)),
            );
            f.controls.simpleAnswer = "已完成下一步。";
            app.send("Continue after the completed answer, without adding tools.");
          }
          await app.waitFor((e) => e.type === "result" && e.result === "已完成下一步。");
          assert.equal(f.requests.length, 2);
          assert.equal(
            translations().length,
            1,
            "Neither the interrupt nor turn.complete retries the completed answer",
          );
          assert.ok(
            JSON.stringify(f.requests[1].messages).includes(original),
            "The next turn retains the original completed answer",
          );
          assert.ok(
            f.requests.every((r) => !/【译文】|Translator ·/.test(JSON.stringify(r.messages))),
            "No display text enters model context",
          );
          assert.doesNotMatch(
            readFileSync(join(dir, "debug.log"), "utf8"),
            /translator[^\n]*(?:hook skipped|reload failed|does not validate)/i,
          );
        } finally {
          release();
          await app.close();
          f.server.closeAllConnections();
          await new Promise((resolve) => f.server.close(resolve));
          if (process.env.KEEP_TRANSLATION_TEST === "1") console.error(`Synthetic headless artifacts: ${dir}`);
          else rmSync(dir, { recursive: true, force: true });
        }
      },
    );

for (const selection of ["AskUserQuestion", "ExitPlanMode"])
  for (const interrupt of [false, true])
    test(
      `real Claude: pending ${selection} output survives without approval (interrupt=${interrupt})`,
      {
        skip: version.status !== 0 && "Claude Code not installed",
        timeout: 45000,
      },
      async () => {
        const dir = realpathSync(mkdtempSync(join(tmpdir(), "translator-plan-"))),
          id = randomUUID();
        for (const part of ["pi", "shared", "claude-code"])
          cpSync(join(source, part), join(dir, "translator", part), {
            recursive: true,
            filter: (p) => !p.includes("/.claude-plugin/types/"),
          });
        cpSync(join(source, "package.json"), join(dir, "translator", "package.json"));
        const config = join(dir, "config.json");
        writeFileSync(
          config,
          JSON.stringify({ enabled: true, outputEnabled: true, timeoutMs: 5000, cacheEnabled: false }),
        );
        const f = await fixture(false, selection);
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
          TRANSLATOR_CONFIG: config,
          TRANSLATOR_PI: "/no-pi",
          TRANSLATOR_DISABLE: "0",
          TRANSLATOR_NO_PERSIST: "0",
        };
        const journal = () => readRecords(join(dir, "claude-sessions", `${id}.jsonl`));
        const app = session(dir, env, id, ["--session-id", id, "--permission-mode", "plan"]);
        let release;
        f.controls.outputGate = new Promise((resolve) => {
          release = resolve;
        });
        try {
          await app.attach();
          app.send("Present the fixture plan, without modifying files.");
          const approval = await app.waitFor((e) => e.type === "control_request" && e.request.tool_name === selection);
          const original = structuredClone(approval.request.input);
          await eventually(
            () => f.translations.length,
            (count) => count === 1,
          );
          assert.equal(f.requests.length, 1);
          if (interrupt) await app.interrupt();
          release();
          await eventually(journal, (rows) =>
            rows.some((r) => r.status === "translated" && r.original === "The fixture plan is ready for approval."),
          );
          const pendingCalls = selection === "AskUserQuestion" ? 2 : 1;
          await eventually(
            () => f.translations.length,
            (count) => count === pendingCalls,
          );
          const row = await app.waitFor(
            (e) => e.type === "assistant" && textOf(e.message.content) === "The fixture plan is ready for approval.",
          );
          await eventually(
            () =>
              app.render("AssistantMessage", `${row.message.id}-t0`, {
                text: "The fixture plan is ready for approval.",
                isFirstOfReply: true,
              }),
            (r) => lines(r.tree).includes("【译文】The fixture plan is ready for approval."),
          );
          assert.deepEqual(approval.request.input, original, "Plan approval arguments are never rewritten");
          if (!interrupt)
            app.approve(
              approval,
              selection === "AskUserQuestion"
                ? { ...original, answers: { "What should happen next?": "Review" } }
                : original,
            );
          else app.send("Continue after the fixture interruption.");
          await app.waitFor((e) => e.type === "result" && e.result === "The selection is complete.");
          await eventually(journal, (rows) =>
            rows.some((r) => r.status === "translated" && r.original === "The selection is complete."),
          );
          assert.equal(f.translations.length, pendingCalls + 1, "No interruption retry or turn.complete duplicate");
          assert.equal(f.requests.length, 2);
          assert.ok(
            f.requests.every((r) => !/【译文】|Translator ·/.test(JSON.stringify(r.messages))),
            "No display text reaches the next model step",
          );
        } finally {
          release();
          await app.close();
          f.server.closeAllConnections();
          await new Promise((resolve) => f.server.close(resolve));
          if (process.env.KEEP_TRANSLATION_TEST === "1") console.error(`Synthetic plan artifacts: ${dir}`);
          else rmSync(dir, { recursive: true, force: true });
        }
      },
    );

for (const background of [false, true])
  test(
    `real Claude: parallel child inputs, display-only reports, and a pending end-selection (background=${background})`,
    {
      skip: version.status !== 0 && "Claude Code not installed",
      timeout: 90000,
    },
    async () => {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), "translator-tasks-"))),
        id = randomUUID();
      for (const part of ["pi", "shared", "claude-code"])
        cpSync(join(source, part), join(dir, "translator", part), {
          recursive: true,
          filter: (p) => !p.includes("/.claude-plugin/types/"),
        });
      cpSync(join(source, "package.json"), join(dir, "translator", "package.json"));
      const config = join(dir, "config.json");
      writeFileSync(
        config,
        JSON.stringify({ enabled: true, outputEnabled: true, timeoutMs: 5000, cacheEnabled: false }),
      );
      const f = await fixture(background);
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
        TRANSLATOR_CONFIG: config,
        TRANSLATOR_PI: "/no-pi",
        TRANSLATOR_DISABLE: "0",
        TRANSLATOR_NO_PERSIST: "0",
      };
      const journal = () => readRecords(join(dir, "claude-sessions", `${id}.jsonl`));
      const transcript = () => {
        const root = join(dir, "claude", "projects");
        for (const workspace of existsSync(root) ? readdirSync(root) : []) {
          const file = join(root, workspace, `${id}.jsonl`);
          if (existsSync(file)) return readRecords(file);
        }
        return [];
      };
      let app = session(dir, env, id, ["--session-id", id]);
      try {
        await app.attach();
        const originalHuman = background ? humanChinese : humanEnglish;
        const humanId = app.send(originalHuman);
        const question = await app.waitFor(
          (e) => e.type === "control_request" && e.request.tool_name === "AskUserQuestion",
        );
        await eventually(
          () => f.children,
          (rows) => rows.length === 2,
        );
        assert.ok(f.children.some((req) => JSON.stringify(req.messages).includes("Please check the alpha report")));
        assert.ok(
          f.children.some((req) =>
            req.messages.some((row) =>
              typeof row.content === "string"
                ? row.content === englishTask
                : row.content.some((block) => block.type === "text" && block.text === englishTask),
            ),
          ),
          "The English task, including its Chinese filename, is delivered byte-for-byte",
        );
        assert.ok(f.children.every((req) => !JSON.stringify(req.messages).includes("请检查")));
        const translated = await eventually(
          journal,
          (rows) =>
            rows.filter((r) => r.status === "translated" && r.direction === "output" && !r.inputDisplay).length >= 4,
        );
        assert.ok(translated.some((r) => r.original === "Both reports are ready. Choose a next step."));
        const preview = translated.find((r) => r.status === "translated" && r.inputDisplay);
        assert.ok(preview);
        assert.deepEqual(
          [preview.original, preview.submitted, preview.translated],
          [englishTask, englishTask, chinesePreview],
        );
        const taskDraw = await eventually(
          () =>
            app.render("ToolUse", "toolu_beta", {
              tool: "Agent",
              tool_use_id: "toolu_beta",
              input: { prompt: englishTask },
            }),
          (r) => lines(r.tree).includes(chinesePreview),
        );
        assert.equal(taskDraw.props.input.prompt, englishTask);
        const person = await app.render("UserMessage", humanId, {
          text: humanEnglish,
          origin: { kind: "sdk" },
          isExpanded: true,
        });
        if (background)
          assert.ok(
            lines(person.tree).includes(originalHuman),
            "Chinese user history is the exact typed source, not its English submission",
          );
        else assert.equal(person.props.text, originalHuman);
        assert.equal(
          f.translations.filter((r) => r.text.startsWith("Inspect the beta report in ")).length,
          1,
          "No child or renderer duplicate preview",
        );
        assert.equal(
          f.requests.length,
          2,
          "Output is translated before the choice is answered, not after turn.complete",
        );
        const draw = await eventually(
          () =>
            app.render("AskUserQuestion", "toolu_choice", {
              tool: "AskUserQuestion",
              questions: question.request.input.questions,
            }),
          (r) => lines(r.tree).some((line) => line.includes("【译文】What should happen next?")),
        );
        assert.deepEqual(
          draw.props.questions,
          question.request.input.questions,
          "The original labels, values and selection schema are untouched",
        );
        const completedChild = translated.find((r) => r.status === "translated" && r.display?.kind === "agent");
        assert.ok(completedChild, "SendMessage targets a child whose delivered report has completed");
        f.controls.followUp = { to: completedChild.display.id, text: background ? followEnglish : followChinese };
        app.approve(question);
        await app.waitFor((e) => e.type === "result" && e.result === "The selection is complete.");
        await eventually(
          () => f.children,
          (rows) => rows.length === 3,
        );
        const resumedInput = JSON.stringify(f.children.at(-1).messages);
        assert.ok(resumedInput.includes(followEnglish), "SendMessage resumes the completed child with English");
        assert.ok(!resumedInput.includes(followChinese), "The Chinese follow-up is never delivered to the child");
        assert.ok(
          !resumedInput.includes("【译文】") && !resumedInput.includes("Translator ·"),
          "Child context has no display translation",
        );
        const followRecords = await eventually(journal, (rows) =>
          rows.some((r) => r.status === "translated" && r.original === "Follow-up report is ready."),
        );
        const followTask = followRecords.find((r) => r.status === "translated" && r.source === "session.send");
        assert.ok(followTask, "The actual session.send hook translates the resumed instruction");
        assert.equal(followTask.submitted, followEnglish);
        assert.equal(followTask.original, f.controls.followUp.text);
        const report = followRecords.find(
          (r) => r.status === "translated" && r.original === "Follow-up report is ready.",
        );
        assert.equal(report.display.id, completedChild.display.id, "Resumed reports retain the child identity");
        const resumedDraw = await eventually(
          () =>
            app.render("ToolResult", "follow-display", {
              tool_use_id: "follow-display",
              tool: "Agent",
              output: {
                status: "completed",
                agentId: report.display.id,
                content: [{ type: "text", text: report.original }],
              },
              isErrored: false,
              isInterrupted: false,
            }),
          (r) => lines(r.tree).includes(report.translated),
        );
        assert.ok(lines(resumedDraw.tree).includes(background ? `【译文】${followEnglish}` : followChinese));
        const follow = JSON.stringify(f.requests.at(-1).messages);
        if (!background) {
          assert.ok(follow.includes("Alpha report is ready."));
          assert.ok(follow.includes("Beta report is ready."));
        }
        assert.ok(!follow.includes("【译文】"), "Parent-visible tool results never contain display translations");
        assert.ok(!follow.includes("Translator ·"));
        await eventually(journal, (rows) =>
          rows.some((r) => r.status === "translated" && r.original === "The selection is complete."),
        );
        assert.equal(
          f.translations.length,
          background ? 10 : 9,
          "Each input, preview and completed report translates exactly once",
        );
        for (const record of translated.filter((r) => r.status === "translated" && r.display?.kind === "agent")) {
          const out = {
            status: "completed",
            agentId: record.display.id,
            content: [{ type: "text", text: record.original }],
          };
          const rendered = await eventually(
            () =>
              app.render("ToolResult", `display-${record.display.id}`, {
                tool_use_id: `display-${record.display.id}`,
                tool: "Agent",
                output: out,
                isErrored: false,
                isInterrupted: false,
              }),
            (r) => lines(r.tree).includes(record.translated),
          );
          assert.deepEqual(rendered.props.output, out);
          if (background) {
            const notification = {
              text: record.original,
              origin: { kind: "task-notification" },
              isExpanded: true,
              task: { id: record.display.id, status: "completed" },
            };
            const drawn = await app.render("UserMessage", `notification-${record.display.id}`, notification);
            assert.ok(lines(drawn.tree).includes(record.translated));
            assert.equal(
              drawn.props.text,
              record.original,
              "A background notification stays model-visible in the original language",
            );
          }
        }
        const row = transcript().find(
          (r) => r.type === "assistant" && textOf(r.message?.content) === "Both reports are ready. Choose a next step.",
        );
        assert.ok(row);
        const answer = await eventually(
          () =>
            app.render("AssistantMessage", `${row.message.id}-t0`, {
              text: "Both reports are ready. Choose a next step.",
              isFirstOfReply: true,
            }),
          (r) => lines(r.tree).some((line) => line.startsWith("【译文】Both reports")),
        );
        assert.ok(lines(answer.tree).includes("Translator · Output · display only"));
        await app.close();
        app = session(dir, env, id, ["--resume", id]);
        await app.attach();
        const restored = await eventually(
          () =>
            app.render("AskUserQuestion", "toolu_choice", {
              tool: "AskUserQuestion",
              questions: question.request.input.questions,
            }),
          (r) => lines(r.tree).some((line) => line.includes("【译文】What should happen next?")),
        );
        assert.deepEqual(restored.props.questions, question.request.input.questions);
        const restoredTask = await app.render("ToolUse", "toolu_beta", {
          tool: "Agent",
          tool_use_id: "toolu_beta",
          input: { prompt: englishTask },
        });
        assert.ok(lines(restoredTask.tree).includes(chinesePreview));
        assert.equal(restoredTask.props.input.prompt, englishTask);
        f.controls.followAgain = f.controls.followUp;
        app.send("Continue the completed child after reloading the session.");
        await app.waitFor((e) => e.type === "result" && e.result === "The selection is complete.");
        await eventually(
          () => f.children.length,
          (n) => n === 4,
        );
        await eventually(
          journal,
          (rows) =>
            rows.filter((r) => r.status === "translated" && r.original === "Follow-up report is ready.").length === 2,
        );
        await eventually(
          journal,
          (rows) =>
            rows.filter((r) => r.status === "translated" && r.original === "The selection is complete.").length === 2,
        );
        assert.equal(
          f.translations.length,
          background ? 13 : 12,
          "Resumed session: one task preparation, one delivered report, one main answer",
        );
        assert.ok(JSON.stringify(f.children.at(-1).messages).includes(followEnglish));
        assert.ok(!/【译文】|Translator ·/.test(JSON.stringify(f.children.at(-1).messages)));
        assert.ok(!/【译文】|Translator ·/.test(JSON.stringify(f.requests.at(-1).messages)));
        assert.doesNotMatch(
          readFileSync(join(dir, "debug.log"), "utf8"),
          /translator[^\n]*(?:hook skipped|reload failed|does not validate)/i,
        );
      } finally {
        await app.close();
        f.server.closeAllConnections();
        await new Promise((resolve) => f.server.close(resolve));
        if (process.env.KEEP_TRANSLATION_TEST === "1") console.error(`Synthetic task artifacts: ${dir}`);
        else rmSync(dir, { recursive: true, force: true });
      }
    },
  );
