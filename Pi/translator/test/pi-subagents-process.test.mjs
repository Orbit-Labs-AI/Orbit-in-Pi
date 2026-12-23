import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readRecords } from "../shared/history.mjs";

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
    /* Host absence is a reported skip, not simulated process coverage. */
  }
}
const cli = sdkPath && join(dirname(sdkPath), "cli.js");
const example = sdkPath && join(dirname(sdkPath), "../examples/extensions/subagent/index.ts");
const entry = fileURLToPath(new URL("../pi/index.ts", import.meta.url));
const options = {
  skip: !cli || !existsSync(cli) || !existsSync(example) ? "Pi SDK/example not installed; set PI_SDK_PATH" : false,
  timeout: 60000,
};
const textOf = (row) =>
  typeof row.content === "string"
    ? row.content
    : (row.content ?? [])
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join("\n");
const english = "Read ./src/组件Panel.vue without edits.";
const chinese = "请检查 ./src/组件Panel.vue。";
const originalHuman = "请运行离线子代理测试。";
const translatedHuman = "Run the offline subagent test.";
const translate = (text, output) =>
  output
    ? text
        .replace("Read ", "阅读 ")
        .replace(" without edits.", "，不要修改。")
        .replace("Then inspect ", "然后检查 ")
        .replace("Child report one.", "子代理报告一。")
        .replace("Child report two.", "子代理报告二。")
    : text.replace(originalHuman, translatedHuman).replace("请检查 ", "Inspect ").replace("。", ".");

// Launch the actual Pi CLI and its UNMODIFIED official subagent example. The
// example launches real JSON-mode Pi subprocesses, not an executeTool stub.
// HOME, agent settings, auth, sessions, provider and model responses are isolated.
for (const [mode, chineseReport] of [
  ["single", false],
  ["parallel", false],
  ["chain", false],
  ["chain", true],
])
  test(
    `actual Pi child processes: ${mode} tasks, Chinese display, exact history and original chain handoff (Chinese reports=${chineseReport})`,
    options,
    async (t) => {
      const dir = mkdtempSync(join(tmpdir(), "translator-pi-process-"));
      const agentDir = join(dir, "agent"),
        sessionFile = join(dir, "session.jsonl"),
        processesFile = join(dir, "processes.jsonl");
      mkdirSync(join(agentDir, "agents"), { recursive: true });
      mkdirSync(join(agentDir, "extensions"), { recursive: true });
      writeFileSync(
        join(agentDir, "agents", "worker.md"),
        "---\nname: worker\ndescription: Offline child process fixture\ntools: read\n---\nYou are the offline-pi-child-fixture. Return only the local synthetic report.\n",
      );
      writeFileSync(
        join(agentDir, "settings.json"),
        JSON.stringify({
          extensions: [entry, example],
          retry: { enabled: false },
          compaction: { enabled: false },
          skills: [],
          promptTemplates: [],
          themes: [],
        }),
      );
      writeFileSync(
        join(dir, "translator.json"),
        JSON.stringify({
          enabled: true,
          outputEnabled: true,
          cacheEnabled: false,
          appendLanguageInstruction: false,
          timeoutMs: 5000,
        }),
      );
      const humanSource =
        mode === "parallel" ? "Run the offline subagent test.  \nKeep this original spacing." : originalHuman;
      const plan =
        mode === "single"
          ? { agent: "worker", task: english, agentScope: "user" }
          : {
              [mode === "parallel" ? "tasks" : "chain"]: [
                { agent: "worker", task: chinese },
                { agent: "worker", task: mode === "chain" ? `${english}\nThen inspect {previous}` : english },
              ],
              agentScope: "user",
            };
      const requests = [],
        inputRequests = [],
        outputRequests = [],
        childRequests = [];
      let issued = false,
        childCount = 0,
        proc;
      const server = createServer(async (req, res) => {
        let body = "";
        for await (const chunk of req) body += chunk;
        const request = JSON.parse(body),
          system = JSON.stringify(request.messages[0]);
        const direction = system.includes("prompt translator")
          ? "input"
          : system.includes("response translator")
            ? "output"
            : system.includes("offline-pi-child-fixture")
              ? "child"
              : "parent";
        requests.push({ direction, request });
        if (direction === "input") inputRequests.push(request);
        if (direction === "output") outputRequests.push(request);
        if (direction === "child") childRequests.push(request);
        const tool = direction === "parent" && !issued;
        if (tool) issued = true;
        const delta = tool
          ? {
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "process-subagent-call",
                  type: "function",
                  function: { name: "subagent", arguments: JSON.stringify(plan) },
                },
              ],
            }
          : {
              role: "assistant",
              content:
                direction === "input" || direction === "output"
                  ? translate(textOf(request.messages.at(-1)), direction === "output")
                  : direction === "child"
                    ? chineseReport
                      ? `子代理原始报告${++childCount}。`
                      : `Child report ${++childCount === 1 ? "one" : "two"}.`
                    : "主任务完成。",
            };
        const chunk = (delta, finish_reason) =>
          JSON.stringify({
            id: "local-process-fixture",
            object: "chat.completion.chunk",
            created: 1,
            model: "local",
            choices: [{ index: 0, delta, finish_reason }],
          });
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.end(`data: ${chunk(delta, null)}\n\ndata: ${chunk({}, tool ? "tool_calls" : "stop")}\n\ndata: [DONE]\n\n`);
      });
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      t.after(async () => {
        if (proc && proc.exitCode === null) {
          try {
            process.kill(-proc.pid, "SIGKILL");
          } catch {
            /* Already exited. */
          }
        }
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
        if (process.env.KEEP_TRANSLATION_TEST === "1") console.error(`Synthetic Pi subprocess artifacts: ${dir}`);
        else rmSync(dir, { recursive: true, force: true });
      });
      writeFileSync(
        join(agentDir, "extensions", "offline.ts"),
        `import { appendFileSync } from 'node:fs';
export default function(pi) {
  const parent = process.env.TRANSLATOR_PI_PARENT;
  pi.registerProvider('subprocess-fixture', { baseUrl: ${JSON.stringify(`http://127.0.0.1:${server.address().port}/v1`)}, api: 'openai-completions', apiKey: 'offline-only',
    models: [{ id: 'local', name: 'Offline process fixture', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000, maxTokens: 4096 }] });
  pi.on('session_start', (_e, ctx) => { appendFileSync(${JSON.stringify(processesFile)}, JSON.stringify({ pid: process.pid, ppid: process.ppid, parent, mode: ctx.mode }) + '\\n'); });
}`,
      );
      // Do not forward any provider credentials or personal extension paths. PI_OFFLINE
      // also prevents model-catalog/startup network activity in the child processes.
      const env = {
        PATH: process.env.PATH,
        HOME: dir,
        TMPDIR: tmpdir(),
        LANG: "en_US.UTF-8",
        NO_COLOR: "1",
        PI_CODING_AGENT_DIR: agentDir,
        PI_OFFLINE: "1",
        TRANSLATOR_CONFIG: join(dir, "translator.json"),
        TRANSLATOR_DISABLE: "0",
      };
      proc = spawn(
        process.execPath,
        [
          cli,
          "--mode",
          "json",
          "-p",
          "--session",
          sessionFile,
          "--model",
          "subprocess-fixture/local",
          "--thinking",
          "off",
          "--no-skills",
          "--no-prompt-templates",
          "--no-themes",
          "--no-context-files",
          "--system-prompt",
          "You are the offline-pi-parent-fixture.",
          humanSource,
        ],
        { cwd: dir, env, detached: true, stdio: ["ignore", "pipe", "pipe"] },
      );
      let stdout = "",
        stderr = "";
      proc.stdout.on("data", (chunk) => {
        stdout += chunk;
      });
      proc.stderr.on("data", (chunk) => {
        stderr += chunk;
      });
      const code = await new Promise((resolve, reject) => {
        proc.once("error", reject);
        proc.once("close", resolve);
      });
      assert.equal(code, 0, stderr);
      const entries = readRecords(sessionFile),
        tool = entries.find((row) => row.type === "message" && row.message?.role === "toolResult");
      assert.ok(tool, stderr + stdout.slice(-1000));
      assert.equal(tool.message.isError, false, JSON.stringify(tool.message));
      const count = mode === "single" ? 1 : 2;
      assert.equal(childRequests.length, count, "Actual child provider turns, not synthetic tool returns");
      const processes = readRecords(processesFile);
      const children = processes.filter((row) => row.pid !== proc.pid);
      assert.equal(new Set(children.map((row) => row.pid)).size, count);
      assert.ok(
        children.every((row) => row.ppid === proc.pid),
        "The unmodified example launched direct JSON children",
      );
      assert.ok(childRequests.every((request) => !request.messages.some((row) => textOf(row).includes("请检查"))));
      const englishChild = childRequests.find((request) =>
        request.messages.some((row) => textOf(row).includes(english)),
      );
      assert.ok(englishChild, "English task and multilingual literal reach the child byte-for-byte");
      if (mode === "chain")
        assert.ok(
          englishChild.messages.some((row) =>
            textOf(row).includes(chineseReport ? "Then inspect 子代理原始报告1。" : "Then inspect Child report one."),
          ),
          "Original report, including Chinese, replaces {previous} without child retranslation",
        );
      assert.ok(!JSON.stringify(childRequests).includes("子代理报告"));
      const cards = entries.filter((row) => row.type === "custom" && row.data?.subagent);
      const inputs = cards.filter((row) => row.data.direction === "input"),
        outputs = cards.filter((row) => row.data.direction === "output");
      assert.equal(inputs.length, count);
      assert.equal(outputs.length, chineseReport ? 0 : count);
      assert.equal(
        inputs.find((row) => row.data.original.startsWith("Read ")).data.displayText,
        mode === "chain"
          ? "阅读 ./src/组件Panel.vue，不要修改。\n然后检查 {previous}"
          : "阅读 ./src/组件Panel.vue，不要修改。",
      );
      assert.ok(outputs.every((row) => row.data.translated.startsWith("子代理报告")));
      assert.equal(
        inputRequests.length,
        mode === "chain" ? 2 : 1,
        "Only Chinese human/child instructions translate to English",
      );
      assert.equal(
        outputRequests.length,
        chineseReport ? 1 : count + 1,
        "One task preview and one translation per English report; the explicit task handoff avoids duplicate child calls",
      );
      assert.ok(
        tool.message.details.results.every((result) => !result.stderr.includes("子代理报告")),
        "The prepared task parent owns report display, not an inferred PID",
      );
      const wire = JSON.stringify(requests.filter((row) => row.direction === "parent"));
      assert.ok(
        !wire.includes("子代理报告") && !wire.includes("不要修改"),
        "Display text never enters the main model context",
      );
      assert.ok(
        wire.includes(
          chineseReport ? "子代理原始报告2。" : mode === "chain" ? "Child report two." : "Child report one.",
        ),
        "The official chain returns its original final child report",
      );
      const human = entries.find((row) => row.type === "custom" && row.customType === "prompt-translation");
      if (mode === "parallel")
        assert.equal(human, undefined, "An English human prompt never gets a generated task preview");
      else
        assert.equal(
          human.data.original,
          humanSource,
          "Human history retains its exact original, independently of generated tasks",
        );
      assert.ok(
        entries.some(
          (row) =>
            row.type === "message" &&
            row.message?.role === "user" &&
            textOf(row.message) === (mode === "parallel" ? humanSource : translatedHuman),
        ),
      );
    },
  );

for (const [nested, unanchored] of [
  [false, false],
  [true, false],
  [false, true],
])
  test(
    `actual custom-launched JSON session: inherited ${unanchored ? "unanchored chain ticket" : "PID"} cannot suppress ${nested ? "nested or final" : "input or final"} translation`,
    options,
    async (t) => {
      const dir = mkdtempSync(join(tmpdir(), "translator-pi-custom-child-"));
      const agentDir = join(dir, "agent"),
        snapshots = join(dir, "snapshots.jsonl");
      mkdirSync(join(agentDir, "agents"), { recursive: true });
      writeFileSync(
        join(agentDir, "agents", "worker.md"),
        "---\nname: worker\ndescription: Offline grandchild\ntools: read\n---\nYou are the offline-grandchild-fixture.\n",
      );
      writeFileSync(
        join(dir, "translator.json"),
        JSON.stringify({ enabled: true, outputEnabled: true, cacheEnabled: false, timeoutMs: 5000 }),
      );
      const requests = [];
      let proc,
        parentIssued = false,
        childIssued = false;
      const server = createServer(async (req, res) => {
        let body = "";
        for await (const chunk of req) body += chunk;
        const request = JSON.parse(body),
          system = JSON.stringify(request.messages[0]);
        const kind = system.includes("prompt translator")
          ? "input"
          : system.includes("response translator")
            ? "output"
            : system.includes("offline-grandchild-fixture")
              ? "grandchild"
              : system.includes("offline-custom-child-fixture")
                ? "child"
                : "parent";
        requests.push({ kind, request });
        let tool;
        if (kind === "parent" && !parentIssued) {
          parentIssued = true;
          tool = { name: "launch_session_fixture", arguments: "{}" };
        }
        if (kind === "child" && nested && !childIssued) {
          childIssued = true;
          tool = { name: "subagent", arguments: JSON.stringify({ agent: "worker", task: chinese }) };
        }
        const source = textOf(request.messages.at(-1));
        const delta = tool
          ? { role: "assistant", tool_calls: [{ index: 0, id: kind + "-launch", type: "function", function: tool }] }
          : {
              role: "assistant",
              content:
                kind === "input"
                  ? translate(source, false)
                  : kind === "output"
                    ? source
                        .replace("Completed delegated report.", "已完成委派报告。")
                        .replace("Grandchild report.", "嵌套子任务报告。")
                    : kind === "parent"
                      ? "主任务完成。"
                      : kind === "grandchild"
                        ? "Grandchild report."
                        : "Completed delegated report.",
            };
        const chunk = (delta, finish_reason) =>
          JSON.stringify({
            id: "custom-child",
            object: "chat.completion.chunk",
            created: 1,
            model: "local",
            choices: [{ index: 0, delta, finish_reason }],
          });
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.end(`data: ${chunk(delta, null)}\n\ndata: ${chunk({}, tool ? "tool_calls" : "stop")}\n\ndata: [DONE]\n\n`);
      });
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      t.after(async () => {
        if (proc && proc.exitCode === null) {
          try {
            process.kill(-proc.pid, "SIGKILL");
          } catch {
            /* Already gone. */
          }
        }
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
        rmSync(dir, { recursive: true, force: true });
      });
      const fixture = join(dir, "custom-launcher.ts");
      writeFileSync(
        fixture,
        `import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
export default function(pi) {
  pi.registerProvider('custom-child-fixture', { baseUrl: ${JSON.stringify(`http://127.0.0.1:${server.address().port}/v1`)}, api: 'openai-completions', apiKey: 'offline-only',
    models: [{ id: 'local', name: 'Offline custom child', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000, maxTokens: 4096 }] });
  pi.registerTool({ name: 'launch_session_fixture', label: 'Launch', description: 'Offline custom launcher', parameters: { type: 'object', properties: {} },
    execute: async (_id, _args, signal) => {
      const env = { ...process.env, TRANSLATOR_PI_PARENT: String(process.pid) };
      if (${unanchored}) {
        const empty = { length: 0, hash: createHash('sha256').update('').digest('hex') };
        env.TRANSLATOR_PI_HANDOFF = JSON.stringify({ version: 1, parent: process.pid, tasks: [[empty, empty]] });
      }
      const child = spawn(process.execPath, [${JSON.stringify(cli)}, '--mode', 'json', '-p', '--no-session', '--model', 'custom-child-fixture/local', '--thinking', 'off',
        '--no-context-files', '--no-skills', '--no-prompt-templates', '--no-themes', '--system-prompt', 'You are the offline-custom-child-fixture.', ${JSON.stringify(chinese)}],
        { env, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '', stderr = '';
      child.stdout.on('data', (chunk) => { stdout += chunk; }); child.stderr.on('data', (chunk) => { stderr += chunk; });
      const stop = () => child.kill('SIGTERM'); signal?.addEventListener('abort', stop, { once: true });
      try {
        const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
        if (code !== 0) throw new Error(stderr);
        const messages = stdout.split('\\n').filter(Boolean).map((line) => JSON.parse(line)).filter((row) => row.type === 'message_end' && row.message?.role === 'assistant');
        return { content: messages.at(-1).message.content.filter((part) => part.type === 'text'), details: { childStderr: stderr } };
      } finally { signal?.removeEventListener('abort', stop); }
    } });
  pi.on('agent_settled', (_e, ctx) => appendFileSync(${JSON.stringify(snapshots)}, JSON.stringify({ pid: process.pid,
    entries: ctx.sessionManager.getEntries() }) + '\\n'));
}`,
      );
      writeFileSync(
        join(agentDir, "settings.json"),
        JSON.stringify({
          extensions: [entry, example, fixture],
          retry: { enabled: false },
          compaction: { enabled: false },
        }),
      );
      proc = spawn(
        process.execPath,
        [
          cli,
          "--mode",
          "json",
          "-p",
          "--no-session",
          "--model",
          "custom-child-fixture/local",
          "--thinking",
          "off",
          "--no-context-files",
          "--no-skills",
          "--no-prompt-templates",
          "--no-themes",
          "--system-prompt",
          "Offline custom parent.",
          "Launch the local fixture.",
        ],
        {
          cwd: dir,
          detached: true,
          env: {
            PATH: process.env.PATH,
            HOME: dir,
            TMPDIR: tmpdir(),
            PI_CODING_AGENT_DIR: agentDir,
            PI_OFFLINE: "1",
            TRANSLATOR_CONFIG: join(dir, "translator.json"),
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let stdout = "",
        stderr = "";
      proc.stdout.on("data", (chunk) => {
        stdout += chunk;
      });
      proc.stderr.on("data", (chunk) => {
        stderr += chunk;
      });
      assert.equal(
        await new Promise((resolve, reject) => {
          proc.once("error", reject);
          proc.once("close", resolve);
        }),
        0,
        stderr + stdout.slice(-500),
      );
      const states = readRecords(snapshots);
      const child = states.find(
        (state) => state.pid !== proc.pid && state.entries.some((row) => row.customType === "prompt-translation"),
      );
      assert.ok(child, "The child owns an ordinary translated prompt despite inherited PID/wildcard metadata");
      const original = child.entries.find((row) => row.customType === "prompt-translation");
      assert.equal(original.data.original, chinese);
      assert.equal(original.data.submitted, "Inspect ./src/组件Panel.vue.");
      assert.ok(
        child.entries.some(
          (row) => row.customType === "output-translation" && row.data.translated === "已完成委派报告。",
        ),
      );
      if (nested) {
        assert.ok(child.entries.some((row) => row.customType === "subagent-input-translation"));
        assert.ok(
          child.entries.some(
            (row) =>
              row.customType === "output-translation" &&
              row.data.subagent &&
              row.data.translated === "嵌套子任务报告。",
          ),
        );
      }
      const parent = states.find((state) => state.pid === proc.pid);
      const result = parent.entries.find((row) => row.message?.role === "toolResult").message;
      assert.equal(textOf(result), "Completed delegated report.");
      assert.match(result.details.childStderr, /已完成委派报告/);
      for (const { kind, request } of requests.filter((row) => !["input", "output"].includes(row.kind))) {
        assert.ok(
          !JSON.stringify(request).includes("已完成委派报告") && !JSON.stringify(request).includes("嵌套子任务报告"),
          kind + ": display never enters model context",
        );
        if (kind === "child") assert.ok(!request.messages.some((row) => textOf(row) === chinese));
      }
    },
  );
