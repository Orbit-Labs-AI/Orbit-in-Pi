import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { readRecords } from "../shared/history.mjs";

const version = spawnSync("claude", ["--version"], { encoding: "utf8" });
const original = "The completed answer stays in context.";
const translated = "完成的答案仅供显示。";
async function eventually(read, check, message) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const value = await read();
    if (check(value)) return value;
    await sleep(50);
  }
  assert.fail(message);
}

// A minimal public-API probe, with no Translator code or worker involved. A
// fresh, never-aborted controller is passed to a completion from a host timer;
// the provider step waits for it just as a one-shot headless notice needs to.
// Only the session-start-owned callback survives that step's abort.
for (const owner of ["step", "session"])
  test(
    `real Claude headless timer ownership: ${owner}`,
    {
      skip: version.status !== 0 && "Claude Code not installed",
      timeout: 15000,
    },
    async (t) => {
      const dir = mkdtempSync(join(tmpdir(), "claude-headless-timer-"));
      const observations = join(dir, "observations.jsonl");
      const requests = [];
      let pending,
        closedBeforeReply = false;
      const server = createServer(async (req, res) => {
        let body = "";
        for await (const chunk of req) body += chunk;
        if (!req.url.includes("/messages") || req.url.includes("count_tokens")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          return res.end(JSON.stringify({ input_tokens: 1 }));
        }
        const input = JSON.parse(body);
        const usage = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
        const message = {
          id: `msg_${randomUUID()}`,
          type: "message",
          role: "assistant",
          model: input.model,
          content: [{ type: "text", text: original }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage,
        };
        if (JSON.stringify(input.system).includes("offline-timer-completion")) {
          assert.equal(input.messages.length, 1);
          assert.ok(!input.tools?.length);
          pending = () => {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ...message, content: [{ type: "text", text: translated }] }));
          };
          res.on("close", () => {
            closedBeforeReply = !res.writableEnded;
          });
          return;
        }
        requests.push(input);
        const events = [
          { type: "message_start", message: { ...message, content: [], stop_reason: null } },
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
          { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: original } },
          { type: "content_block_stop", index: 0 },
          { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage },
          { type: "message_stop" },
        ];
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.end(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""));
      });
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      const plugin = join(dir, "probe");
      mkdirSync(join(plugin, ".claude-plugin"), { recursive: true });
      mkdirSync(join(plugin, "hooks"));
      writeFileSync(
        join(plugin, ".claude-plugin", "plugin.json"),
        JSON.stringify({ name: "headless-timer-probe", version: "1.0.0" }),
      );
      writeFileSync(join(plugin, "hooks", "hooks.json"), JSON.stringify({ modules: ["./register.js"] }));
      writeFileSync(
        join(plugin, "hooks", "register.js"),
        `
let job, wake;
async function run($) {
  if (!job) return;
  const current = job;
  job = undefined;
  const stop = new AbortController();
  try {
    const result = await $.model.complete({ model: 'claude-sonnet-4-6', system: 'offline-timer-completion',
      prompt: current.answer, maxTokens: 100 }, { signal: stop.signal });
    await $.process.run(['node', '-e', 'require("node:fs").appendFileSync(process.argv[1], require("node:fs").readFileSync(0))', ${JSON.stringify(observations)}], {
      stdin: JSON.stringify({ result, ownSignalAborted: stop.signal.aborted, stepSignalAborted: current.signal.aborted }) + '\\n',
    });
  } finally { current.resolve(); }
}
export function register(on) {
  ${
    owner === "session"
      ? `on('session.start', async ($, e, next) => {
    $.clock.after(0, async () => {
      while (true) {
        if (!job) await new Promise((resolve) => { wake = resolve; });
        await run($);
      }
    });
    return next(e);
  });`
      : ""
  }
  let first = true;
  on('turn.step', async function* ($, e, next) {
    const result = yield* next(e);
    if (!first) return result;
    first = false;
    const done = new Promise((resolve) => { job = { answer: result.answer, signal: next.signal, resolve }; });
    wake?.();
    ${owner === "step" ? "$.clock.after(0, () => run($));" : ""}
    await Promise.race([done, new Promise((resolve) => {
      next.signal.addEventListener('abort', resolve, { once: true });
      if (next.signal.aborted) resolve();
    })]);
    return result;
  });
}
`,
      );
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
          plugin,
          "--setting-sources",
          "",
          "--strict-mcp-config",
          "--mcp-config",
          '{"mcpServers":{}}',
          "--tools",
          "",
          "--system-prompt",
          "You are an offline timer fixture.",
          "--model",
          "claude-sonnet-4-6",
          "--debug-file",
          join(dir, "debug.log"),
        ],
        {
          cwd: dir,
          stdio: ["pipe", "pipe", "pipe"],
          env: {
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
            CLAUDE_CODE_PLUGIN_DIRS: "",
          },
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
      const exited = new Promise((resolve) => child.on("exit", resolve));
      const send = (value) => child.stdin.write(JSON.stringify(value) + "\n");
      const events = () =>
        out
          .split("\n")
          .filter(Boolean)
          .flatMap((line) => {
            try {
              return [JSON.parse(line)];
            } catch {
              return [];
            }
          });
      try {
        // No ui_attach, render calls, translator controller or timeout can abort it.
        send({ type: "user", message: { role: "user", content: "Give the fixture answer." } });
        await eventually(() => pending, Boolean, `Timer completion did not reach the fixture: ${err}`);
        assert.equal(
          events().some((e) => e.type === "result"),
          false,
          "The original provider step is waiting",
        );
        send({ type: "control_request", request_id: "interrupt-fixture", request: { subtype: "interrupt" } });
        await eventually(
          events,
          (rows) => rows.some((e) => e.type === "control_response" && e.response.request_id === "interrupt-fixture"),
          "Interrupt was not acknowledged",
        );
        await eventually(
          events,
          (rows) => rows.some((e) => e.type === "result"),
          "The interrupted step did not release its wait",
        );
        await sleep(100);
        pending();
        const rows = await eventually(
          () => readRecords(observations),
          (rows) => rows.length === 1,
          `No completion result: ${err}`,
        );
        t.diagnostic(`${version.stdout.trim()}: ${JSON.stringify({ ...rows[0], closedBeforeReply })}`);
        assert.equal(rows[0].ownSignalAborted, false, "The explicit completion controller was never aborted");
        assert.equal(rows[0].stepSignalAborted, true, "The SDK interrupt reached the waiting provider step");
        if (owner === "step")
          assert.equal(
            rows[0].result.reason,
            "aborted",
            "The host still owns the timer completion through its waiting dispatch",
          );
        else
          assert.equal(rows[0].result.text, translated, "A session-owned timer survives the waiting step interruption");
        assert.equal(closedBeforeReply, owner === "step", "Only the step-owned timer loses its pending HTTP exchange");
        send({ type: "user", message: { role: "user", content: "Continue with the original answer." } });
        await eventually(
          events,
          (rows) => rows.filter((e) => e.type === "result").length === 2,
          "The following turn did not finish",
        );
        assert.equal(requests.length, 2);
        assert.ok(JSON.stringify(requests[1].messages).includes(original));
        assert.ok(!JSON.stringify(requests[1].messages).includes(translated));
        assert.doesNotMatch(
          readFileSync(join(dir, "debug.log"), "utf8"),
          /headless-timer-probe[^\n]*(?:hook skipped|reload failed|does not validate)/i,
        );
      } finally {
        child.stdin.end();
        await Promise.race([exited, sleep(200)]);
        child.kill("SIGKILL");
        await exited;
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
        if (process.env.KEEP_TRANSLATION_TEST === "1") console.error(`Synthetic timer artifacts: ${dir}`);
        else rmSync(dir, { recursive: true, force: true });
      }
    },
  );

// The native test kit supplies the actual Cancel button/AbortSignal routing.
// Keep this focused test in our bounded file; generate its host-native .ts only
// in a temporary plugin copy, without editing the shared native test module.
test(
  "real Claude native kit: Cancel stops a session-owned headless translation",
  {
    skip: version.status !== 0 && "Claude Code not installed",
    timeout: 20000,
  },
  () => {
    const dir = mkdtempSync(join(tmpdir(), "claude-headless-cancel-")),
      plugin = join(dir, "translator");
    cpSync(fileURLToPath(new URL("../claude-code", import.meta.url)), plugin, {
      recursive: true,
      filter: (path) => !path.includes("/tests") && !path.includes("/.claude-plugin/types"),
    });
    mkdirSync(join(plugin, "tests"));
    writeFileSync(
      join(plugin, "tests", "headless.test.ts"),
      String.raw`
import { expect, mock, test } from 'claude-code/testing'
import { DEFAULTS } from '../hooks/features.js'
const deferred = () => { let resolve; const promise = new Promise((done) => { resolve = done }); return { promise, resolve } }
test('session-owned output retains explicit Cancel and rejects late success', async ($, on) => {
  const clock = mock.clock(on), started = deferred(), release = deferred(), calls = []
  let completionSignal
  on('clock.after', { ms: 0 }, () => ({ value: undefined }))
  on('session.id', () => ({ value: 'headless-cancel-fixture' }))
  on('session.model', () => ({ value: 'claude-sonnet-4-6' }))
  on('session.surfaces', () => ({ value: [] }))
  on('env.get', (_, e) => ({ value: e.name === 'HOME' ? '/fixture-home' : '0' }))
  on('store.get', () => ({ value: undefined }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', () => ({ cwd: '/fixture' }))
  on('ui.render', () => ({ type: 'Text', props: {}, children: ['Existing band'] }))
  on('ui.toast', () => ({ value: undefined }))
  const response = (input) => {
    const request = JSON.parse(input)
    calls.push(request)
    if (request.operation === 'config') return { status: 'config', config: { ...DEFAULTS, outputEnabled: true }, persistent: true }
    if (request.operation === 'rows') return { status: 'rows', rows: [] }
    if (request.operation === 'lease') return { status: 'acquired' }
    if (request.operation === 'output') return { status: 'prepared', request: { model: 'claude-sonnet-4-6', prompt: 'Isolated fixture answer.', maxTokens: 100 }, continuation: { fixture: true } }
    return { status: 'skipped' }
  }
  on('process.run', (_, e) => ({ value: { exitCode: 0, stdout: JSON.stringify(response(e.init.stdin)), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('process.spawn', async function* (_, e) {
    yield { stream: 'stdout', text: JSON.stringify(response(e.input)) + '\n' }
    return { value: { code: 0, signal: null } }
  })
  on('model.complete', async (_, e, next) => {
    completionSignal = next.signal
    started.resolve()
    await release.promise
    return { value: { isAnswered: true, text: 'Late display-only reply.', usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } }
  })
  on('turn.step', async function* (_, e) {
    return { turnId: e.turnId, index: e.index, answer: 'Keep the completed answer.', toolUses: [], stopReason: 'end_turn', usage: null }
  })
  on('turn.complete', (_, e) => ({ text: e.answer }))
  await $.session.start({ cwd: '/fixture', isInteractive: false })
  await clock.settle()
  const stream = $.turn.step({ turnId: 'headless-cancel', index: 0, model: 'claude-sonnet-4-6', messageCount: 1 })
  const running = (async () => { let step; do { step = await stream.next() } while (!step.done); return step.value })()
  await started.promise
  expect(calls.map((request) => request.operation)).toContain('lease')
  const band = await $.ui.mount({ plugin: 'translator', component: 'AbovePrompt', surface: 'terminal',
    props: { hasSurvey: false, isWorking: true, maxRows: 10, bodyColumns: 115, scroll: { offset: 0, bodyRows: 10 }, view: {} }, viewport: { columns: 120, rows: 40 } })
  expect(await band.find({ key: 'translation-cancel' })).not.toBeUndefined()
  await band.press({ key: 'translation-cancel' })
  expect((await running).answer).toBe('Keep the completed answer.')
  expect(completionSignal.aborted).toBe(true)
  release.resolve()
  await clock.settle()
  expect(calls.some((request) => request.operation === 'finish')).toBe(false)
  const count = calls.filter((request) => request.operation === 'output').length
  await $.turn.complete({ turnId: 'headless-cancel', reason: 'answer', answer: 'Keep the completed answer.', durationMs: 1, isAborted: false })
  expect(calls.filter((request) => request.operation === 'output').length).toBe(count)
  expect(await band.find({ key: 'translation-cancel' })).toBeUndefined()
  await band.unmount()
})
`,
    );
    try {
      const result = spawnSync("claude", ["plugin", "test", plugin], {
        encoding: "utf8",
        cwd: dir,
        timeout: 15000,
        killSignal: "SIGKILL",
        env: {
          ...process.env,
          HOME: dir,
          CLAUDE_CONFIG_DIR: join(dir, "claude"),
          CLAUDE_CODE_PLUGIN_DIRS: "",
          ANTHROPIC_API_KEY: "offline-fixture-only",
          ANTHROPIC_AUTH_TOKEN: "",
          ANTHROPIC_BASE_URL: "http://127.0.0.1:1",
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
          DISABLE_TELEMETRY: "1",
          DISABLE_ERROR_REPORTING: "1",
          CLAUDE_CODE_USE_BEDROCK: "0",
          CLAUDE_CODE_USE_VERTEX: "0",
          CLAUDE_CODE_USE_FOUNDRY: "0",
        },
      });
      assert.equal(result.status, 0, `${result.error ?? ""}\n${result.stdout}\n${result.stderr}`);
      assert.match(result.stdout + result.stderr, /1 pass/);
    } finally {
      if (process.env.KEEP_TRANSLATION_TEST === "1") console.error(`Synthetic native Cancel artifacts: ${dir}`);
      else rmSync(dir, { recursive: true, force: true });
    }
  },
);
