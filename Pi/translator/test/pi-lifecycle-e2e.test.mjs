import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readRecords } from "../shared/history.mjs";
import { EXAMPLE_PARAMETERS } from "./fixtures/pi-example.mjs";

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
    /* Host-dependent coverage must skip explicitly. */
  }
}
const cli = sdkPath && join(dirname(sdkPath), "cli.js");
const entry = fileURLToPath(new URL("../pi/index.ts", import.meta.url));
const options = { skip: !cli || !existsSync(cli) ? "Pi CLI not installed; set PI_SDK_PATH" : false, timeout: 30000 };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const textOf = (row) =>
  typeof row.content === "string"
    ? row.content
    : (row.content ?? [])
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n");
const outputs = (entries) => entries.filter((row) => row.customType === "output-translation");
async function until(predicate, detail) {
  for (let i = 0; i < 1000; i++) {
    if (predicate()) return;
    await sleep(10);
  }
  assert.fail("Timed out: " + detail());
}

// Actual CLI framing, settlement and process lifetime, with local HTTP only.
// The subagent tool here is an SDK-contract fixture; real children are exercised
// separately by pi-subagents-process.test.mjs with the unmodified shipped tool.
async function fixture(t, { mode = "rpc", batch = false, interruptBefore = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "translator-pi-lifecycle-e2e-"));
  const agentDir = join(dir, "agent"),
    sessionFile = join(dir, "session.jsonl"),
    extension = join(dir, "fixture.ts");
  mkdirSync(agentDir);
  const f = {
    records: [],
    requests: [],
    started: Promise.withResolvers(),
    release: Promise.withResolvers(),
    stdout: "",
    stderr: "",
    closed: false,
  };
  let issued = false,
    mainCount = 0,
    held = false;
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const request = JSON.parse(body),
      output = JSON.stringify(request.messages[0]).includes("response translator");
    f.requests.push({ output, request });
    if (output && !held) {
      held = true;
      f.started.resolve();
      await f.release.promise;
    }
    if (res.destroyed) return;
    const tool = !output && batch && !issued;
    if (!output) mainCount++;
    if (tool) issued = true;
    const text = output
      ? textOf(request.messages.at(-1))
          .replace("First completed answer.", "第一个完成的回答。")
          .replace("Second completed answer.", "第二个完成的回答。")
          .replace("Child report one.", "子任务报告一。")
          .replace("Child report two.", "子任务报告二。")
      : batch
        ? "主任务完成。"
        : mainCount === 1
          ? "First completed answer."
          : "Second completed answer.";
    const delta = tool
      ? {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: "completed-batch",
              type: "function",
              function: {
                name: "subagent",
                arguments: JSON.stringify({
                  tasks: [
                    { agent: "worker", task: "one.txt" },
                    { agent: "worker", task: "two.txt" },
                  ],
                }),
              },
            },
          ],
        }
      : { role: "assistant", content: text };
    const chunk = (delta, finish_reason) =>
      JSON.stringify({
        id: "local-lifecycle",
        object: "chat.completion.chunk",
        created: 1,
        model: "local",
        choices: [{ index: 0, delta, finish_reason }],
      });
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end(`data: ${chunk(delta, null)}\n\ndata: ${chunk({}, tool ? "tool_calls" : "stop")}\n\ndata: [DONE]\n\n`);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  writeFileSync(
    join(dir, "translator.json"),
    JSON.stringify({ enabled: true, outputEnabled: true, cacheEnabled: false, timeoutMs: 10000 }),
  );
  writeFileSync(
    extension,
    `export default function(pi) {
    pi.registerProvider('lifecycle-e2e', { baseUrl: ${JSON.stringify(`http://127.0.0.1:${server.address().port}/v1`)}, api: 'openai-completions', apiKey: 'offline-only',
      models: [{ id: 'local', name: 'Offline lifecycle', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000, maxTokens: 4096 }] });
    pi.registerTool({ name: 'subagent', label: 'Subagent', description: 'Offline completed-report fixture', parameters: ${JSON.stringify(EXAMPLE_PARAMETERS)},
      execute: async (_id, params) => ({ content: [{ type: 'text', text: 'Child report one.\\nChild report two.' }], details: { mode: 'parallel', results: params.tasks.map((task, index) => ({
        ...task, exitCode: 0, stopReason: 'stop', messages: [{ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: index ? 'Child report two.' : 'Child report one.' }] }],
      })) } }) });
    // Registered before Translator. Interrupt only the producing operation after
    // a complete message, never the extension's separate display request.
    if (${JSON.stringify(mode)} !== 'rpc') {
      let timer;
      pi.on('turn_end', (event, ctx) => { if (event.outcome === 'completed') {
        if (${interruptBefore}) ctx.abort(); else timer = setTimeout(() => ctx.abort(), 30);
      } });
      pi.on('session_shutdown', () => clearTimeout(timer));
    }
  }`,
  );
  writeFileSync(
    join(agentDir, "settings.json"),
    JSON.stringify({ extensions: [extension, entry], retry: { enabled: false }, compaction: { enabled: false } }),
  );
  const args = [
    cli,
    "--mode",
    mode === "print" ? "text" : mode,
    "--session",
    sessionFile,
    "--model",
    "lifecycle-e2e/local",
    "--thinking",
    "off",
    "--no-context-files",
    "--no-skills",
    "--no-prompt-templates",
    "--no-themes",
    "--system-prompt",
    "Offline lifecycle fixture.",
  ];
  if (mode !== "rpc") args.push("-p", "Run the local lifecycle fixture.");
  const proc = spawn(process.execPath, args, {
    cwd: dir,
    detached: true,
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      PATH: process.env.PATH,
      HOME: dir,
      TMPDIR: tmpdir(),
      PI_CODING_AGENT_DIR: agentDir,
      PI_OFFLINE: "1",
      TRANSLATOR_CONFIG: join(dir, "translator.json"),
    },
  });
  let buffered = "";
  proc.stdout.on("data", (chunk) => {
    f.stdout += chunk;
    if (mode === "print") return;
    buffered += chunk;
    const lines = buffered.split("\n");
    buffered = lines.pop();
    for (const line of lines.filter(Boolean)) f.records.push(JSON.parse(line));
  });
  proc.stderr.on("data", (chunk) => {
    f.stderr += chunk;
  });
  if (mode !== "rpc") proc.stdin.end();
  f.exit = new Promise((resolve, reject) => {
    proc.once("error", reject);
    proc.once("close", (code) => {
      f.closed = true;
      resolve(code);
    });
  });
  t.after(async () => {
    f.release.resolve();
    if (!f.closed) {
      proc.stdin.end();
      const graceful = await Promise.race([f.exit.then(() => true), sleep(1000).then(() => false)]);
      if (!graceful) {
        try {
          process.kill(-proc.pid, "SIGKILL");
        } catch {
          /* Already exited. */
        }
        await f.exit;
      }
    }
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  });
  let sequence = 0;
  f.command = async (type, fields = {}) => {
    const id = `request-${sequence++}`;
    proc.stdin.write(JSON.stringify({ id, type, ...fields }) + "\n");
    await until(
      () => f.records.some((row) => row.type === "response" && row.id === id),
      () => `${type}\n${f.stderr}`,
    );
    const response = f.records.find((row) => row.type === "response" && row.id === id);
    assert.equal(response.success, true, JSON.stringify(response));
    return response.data;
  };
  f.entries = () => readRecords(sessionFile);
  if (mode === "rpc") await f.command("get_state");
  return f;
}

for (const batch of [false, true])
  test(
    `real RPC abort releases the run but preserves completed ${batch ? "child reports and siblings" : "output across the next turn"}`,
    options,
    async (t) => {
      const f = await fixture(t, { batch });
      await f.command("prompt", { message: "Run the first fixture." });
      await f.started.promise;
      assert.equal(outputs(f.entries()).length, 0);
      await f.command("abort");
      await until(
        () => f.records.some((row) => row.type === "agent_settled"),
        () => f.stderr,
      );
      assert.equal(
        outputs(f.entries()).length,
        0,
        "Run settlement cannot discard or prematurely publish pending output",
      );
      const firstSettlement = f.records.findIndex((row) => row.type === "agent_settled");
      await f.command("prompt", { message: "Continue while display is pending." });
      await until(
        () => f.records.filter((row) => row.type === "agent_settled").length === 2,
        () => f.stderr,
      );
      if (!batch)
        assert.equal(outputs(f.entries())[0].data.translated, "第二个完成的回答。", "The next answer can finish first");
      f.release.resolve();
      await until(
        () => outputs(f.entries()).length === 2,
        () => JSON.stringify(f.entries()) + f.stderr,
      );
      const cards = outputs(f.entries());
      assert.ok(cards.every((row) => row.data.status === "translated"));
      if (batch) {
        assert.deepEqual(
          cards.map((row) => row.data.subagent.index),
          [0, 1],
        );
        assert.equal(
          textOf(f.entries().find((row) => row.message?.role === "toolResult").message),
          "Child report one.\nChild report two.",
        );
      } else assert.equal(cards.at(-1).data.answerStart, "First completed answer.");
      // The card is in the file before its notice has come through the pipe.
      const previewAt = () =>
        f.records.findIndex(
          (row) =>
            row.type === "extension_ui_request" &&
            row.method === "notify" &&
            /第一个完成的回答|子任务报告一/.test(row.message),
        );
      await until(
        () => previewAt() >= 0,
        () => f.stderr,
      );
      assert.ok(previewAt() > firstSettlement, "RPC display arrives even after the producing run has settled");
      await f.command("prompt", { message: "Verify later model context." });
      await until(
        () => f.records.filter((row) => row.type === "agent_settled").length === 3,
        () => f.stderr,
      );
      for (const { request } of f.requests.filter((row) => !row.output))
        assert.ok(
          !/第一个完成的回答|第二个完成的回答|子任务报告/.test(JSON.stringify(request)),
          "No display translation enters subsequent model context",
        );
    },
  );

test("real RPC session replacement invalidates output already detached by an ordinary abort", options, async (t) => {
  const f = await fixture(t);
  await f.command("prompt", { message: "Finish before replacement." });
  await f.started.promise;
  await f.command("abort");
  assert.equal((await f.command("new_session")).cancelled, false);
  assert.deepEqual(
    outputs(f.entries()).map((row) => row.data.status),
    ["cancelled"],
  );
  const before = await f.command("get_entries");
  f.release.resolve();
  await sleep(50);
  assert.deepEqual(await f.command("get_entries"), before, "An old RPC display job cannot write into the new session");
  await f.command("prompt", { message: "Continue in the replacement session." });
  await until(
    () => f.records.filter((row) => row.type === "agent_settled").length === 2,
    () => f.stderr,
  );
  const current = outputs((await f.command("get_entries")).entries);
  assert.deepEqual(
    current.map((row) => row.data.translated),
    ["第二个完成的回答。"],
  );
});

for (const mode of ["print", "json"])
  for (const interruptBefore of [false, true])
    test(
      `actual ${mode} CLI: abort ${interruptBefore ? "before" : "during"} completed-output translation still waits before exiting`,
      options,
      async (t) => {
        const f = await fixture(t, { mode, interruptBefore });
        await f.started.promise;
        await sleep(150); // The fixture's ctx.abort() fires while the display is held.
        assert.equal(f.closed, false, "A one-shot CLI must not shut down its pending translation");
        assert.equal(outputs(f.entries()).length, 0);
        f.release.resolve();
        assert.equal(await f.exit, 0, f.stderr);
        assert.deepEqual(
          outputs(f.entries()).map((row) => row.data.status),
          ["translated"],
        );
        assert.match(f.stderr, /第一个完成的回答/);
        if (mode === "json") {
          // Pi may stream appendEntry metadata as native JSON protocol records. It must
          // never masquerade as an assistant message or unframed text on stdout.
          assert.ok(f.records.some((row) => row.type === "agent_settled" && row.aborted));
          assert.ok(
            f.records
              .filter((row) => row.type.startsWith("message_"))
              .every((row) => !JSON.stringify(row).includes("第一个完成的回答")),
          );
        } else assert.equal(f.stdout.trim(), "First completed answer.");
      },
    );
