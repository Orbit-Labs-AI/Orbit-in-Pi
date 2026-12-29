import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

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
    /* Missing hosts explicitly skip; never use personal settings/auth. */
  }
}
const options = {
  skip: !sdkPath || !existsSync(sdkPath) ? "Pi SDK not installed; set PI_SDK_PATH" : false,
  timeout: 20000,
};
const entryPath = fileURLToPath(new URL("../pi/index.ts", import.meta.url));
const textOf = (message) =>
  typeof message.content === "string"
    ? message.content
    : message.content
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n");
const direction = (request) =>
  JSON.stringify(request.messages[0]).includes("prompt translator")
    ? "input"
    : JSON.stringify(request.messages[0]).includes("response translator")
      ? "output"
      : "main";
const task = (agent, text = "请检查代码。") => ({ agent, task: text, cwd: "/tmp/synthetic-workspace" });
const paramsFor = (mode) =>
  mode === "single"
    ? task("one")
    : {
        [mode === "parallel" ? "tasks" : "chain"]: [task("one"), task("two", "请检查 {previous} 和 `{literal}`。")],
        agentScope: "user",
        confirmProjectAgents: true,
      };
const cards = (manager, direction) =>
  manager
    .getBranch()
    .filter(
      (entry) => entry.type === "custom" && entry.data?.subagent && (!direction || entry.data.direction === direction),
    );

// Real Pi tool validation, tool_call mutation, execution events, persistence and
// provider wire requests. The subagent TOOL is an offline contract fixture: no
// child agents/processes, private prompts, installation or paid calls are used.
async function fixture(
  t,
  {
    mode = "single",
    nested = false,
    hold,
    failInput = false,
    failOutput = false,
    bypass = false,
    persist = false,
  } = {},
) {
  const sdk = await import(pathToFileURL(sdkPath).href);
  const dir = mkdtempSync(join(tmpdir(), "translator-subagents-host-"));
  const envKeys = ["TRANSLATOR_CONFIG", "TRANSLATOR_DISABLE", "TRANSLATOR_PI_BYPASS", "TRANSLATOR_PI_PARENT"];
  const saved = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  process.env.TRANSLATOR_CONFIG = join(dir, "translator.json");
  delete process.env.TRANSLATOR_DISABLE;
  if (bypass) process.env.TRANSLATOR_PI_BYPASS = "1";
  else delete process.env.TRANSLATOR_PI_BYPASS;
  writeFileSync(
    process.env.TRANSLATOR_CONFIG,
    bypass
      ? "{bad config"
      : JSON.stringify({
          enabled: true,
          outputEnabled: true,
          appendLanguageInstruction: false,
          cacheEnabled: false,
          timeoutMs: 5000,
        }),
  );
  const f = {
    dir,
    requests: [],
    executed: [],
    dispatched: [],
    results: [],
    returned: [],
    observed: [],
    errors: [],
    plan: paramsFor(mode),
    issue: true,
    hold,
    failInput,
    failOutput,
    started: Promise.withResolvers(),
    release: Promise.withResolvers(),
    disconnected: Promise.withResolvers(),
  };
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const request = JSON.parse(body),
      kind = direction(request);
    f.requests.push(request);
    if (f.hold === kind) {
      res.on("close", () => f.disconnected.resolve());
      f.started.resolve();
      await f.release.promise;
    }
    if (res.destroyed) return;
    if ((kind === "input" && f.failInput) || (kind === "output" && f.failOutput)) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Synthetic translation failure", type: "invalid_request_error" } }));
      return;
    }
    const source = textOf(request.messages.at(-1));
    const tool = kind === "main" && f.issue;
    if (tool) f.issue = false;
    const delta = tool
      ? {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: "subagent-call",
              type: "function",
              function: {
                name: nested ? "delegate_fixture" : "subagent",
                arguments: JSON.stringify(nested ? {} : f.plan),
              },
            },
          ],
        }
      : {
          role: "assistant",
          content:
            kind === "input"
              ? source.replaceAll("请检查", "Please check").replaceAll("代码。", "the code.")
              : kind === "output"
                ? "展示专用子任务译文。"
                : "主任务完成。",
        };
    const chunk = (delta, finish_reason) =>
      JSON.stringify({
        id: "subagent-fixture",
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
    f.release.resolve();
    if (f.runtime) await f.runtime.dispose();
    else {
      await f.session?.abort();
      f.session?.dispose();
    }
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  });
  const modelRuntime = await sdk.ModelRuntime.create({
    authPath: join(dir, "auth.json"),
    modelsPath: null,
    modelsStorePath: join(dir, "models-store.json"),
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
  modelRuntime.registerProvider("subagent-fixture", {
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    api: "openai-completions",
    apiKey: "local-fixture-only",
    models: [
      {
        id: "local",
        name: "Offline subagent fixture",
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128000,
        maxTokens: 4096,
      },
    ],
  });
  const item = {
    type: "object",
    properties: { agent: { type: "string" }, task: { type: "string" }, cwd: { type: "string" } },
    required: ["agent", "task"],
  };
  const schema = {
    type: "object",
    properties: {
      ...item.properties,
      tasks: { type: "array", items: item },
      chain: { type: "array", items: item },
      agentScope: { type: "string" },
      confirmProjectAgents: { type: "boolean" },
    },
    required: [],
  };
  const settingsManager = sdk.SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } });
  const resourceLoader = new sdk.DefaultResourceLoader({
    cwd: dir,
    agentDir: join(dir, "agent"),
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    systemPrompt: "Offline subagent API test",
    appendSystemPromptOverride: () => [],
    additionalExtensionPaths: [entryPath],
    extensionFactories: [
      (pi) => {
        pi.registerTool({
          name: "subagent",
          label: "Subagent",
          description: "Offline subagent contract fixture",
          parameters: schema,
          outputSchema: { type: "object", properties: { original: { type: "boolean" } }, required: ["original"] },
          execute: async (_id, params) => {
            f.executed.push(structuredClone(params));
            const tasks = params.tasks || params.chain || [params],
              mode = params.tasks ? "parallel" : params.chain ? "chain" : "single";
            let previous = "";
            const results = tasks.map((item, index) => {
              const dispatched = mode === "chain" ? item.task.replace(/\{previous\}/g, previous) : item.task;
              f.dispatched.push(dispatched);
              const text = `Original child answer ${index + 1}.`;
              previous = text;
              return {
                agent: item.agent,
                task: dispatched,
                exitCode: 0,
                stopReason: "stop",
                messages: [
                  { role: "user", content: [{ type: "text", text: dispatched }] },
                  {
                    role: "assistant",
                    stopReason: "stop",
                    content: [
                      { type: "thinking", thinking: "PRIVATE synthetic child reasoning" },
                      { type: "text", text },
                      { type: "text", text: "Another public paragraph." },
                    ],
                  },
                ],
              };
            });
            const result = {
              content: [
                {
                  type: "text",
                  text: "ORIGINAL RESULT: " + results.map((r) => r.messages.at(-1).content[1].text).join("\n"),
                },
              ],
              details: { mode, results },
              structuredContent: { original: true },
            };
            f.results.push(structuredClone(result));
            f.returned.push(result);
            return result;
          },
        });
        pi.on("tool_execution_end", (event) => {
          f.observed.push(structuredClone(event.result));
        });
        if (nested)
          pi.registerTool({
            name: "delegate_fixture",
            label: "Delegate",
            description: "Call subagent through public executeTool",
            parameters: { type: "object", properties: {} },
            execute: (_id, _args, signal, _onUpdate, ctx) => ctx.executeTool("subagent", f.plan, { signal }),
          });
      },
    ],
  });
  const services = {
    cwd: dir,
    agentDir: join(dir, "agent"),
    modelRuntime,
    settingsManager,
    resourceLoader,
    diagnostics: [],
  };
  f.open = async (
    manager = persist ? sdk.SessionManager.create(dir, join(dir, "sessions")) : sdk.SessionManager.inMemory(dir),
    sessionStartEvent,
  ) => {
    f.session?.dispose();
    await resourceLoader.reload();
    assert.deepEqual(resourceLoader.getExtensions().errors, []);
    const { session } = await sdk.createAgentSessionFromServices({
      services,
      sessionStartEvent,
      model: modelRuntime.getModel("subagent-fixture", "local"),
      thinkingLevel: "off",
      tools: nested ? ["subagent", "delegate_fixture"] : ["subagent"],
      sessionManager: manager,
    });
    Object.assign(f, { session, manager });
    await session.bindExtensions({ mode: "print", onError: (error) => f.errors.push(error) });
    return { session, services, diagnostics: [] };
  };
  await f.open();
  f.cancel = async () => {
    const extension = resourceLoader
      .getExtensions()
      .extensions.find((entry) => entry.shortcuts.has(process.platform === "darwin" ? "ctrl+shift+k" : "ctrl+alt+c"));
    await extension.shortcuts
      .get(process.platform === "darwin" ? "ctrl+shift+k" : "ctrl+alt+c")
      .handler(f.session.extensionRunner.createContext());
  };
  return Object.assign(f, { ...sdk, resourceLoader, services });
}

for (const mode of ["single", "parallel", "chain"])
  test(
    `real Pi ${mode}: public tool_call rewrites dispatched tasks, outputs remain original on the provider wire and after resume`,
    options,
    async (t) => {
      const f = await fixture(t, { mode, persist: true });
      await f.session.prompt("Run the offline subagent fixture.");
      assert.equal(f.executed.length, 1);
      const submitted = f.executed[0],
        tasks = submitted.tasks || submitted.chain || [submitted];
      assert.ok(tasks.every((task) => task.task.startsWith("Please check")));
      assert.equal(tasks[0].cwd, "/tmp/synthetic-workspace");
      if (mode === "chain") {
        assert.ok(tasks[1].task.includes("{previous}"), "The operator reaches the real tool unchanged");
        assert.match(
          f.dispatched[1],
          /Original child answer 1\./,
          "Chain handoff uses original output, never its Chinese display translation",
        );
      }
      const outputs = cards(f.manager, "output"),
        inputs = cards(f.manager, "input");
      assert.equal(outputs.length, tasks.length);
      assert.equal(inputs.length, tasks.length);
      assert.deepEqual(
        outputs.map((entry) => entry.data.subagent.index),
        tasks.map((_task, i) => i),
      );
      assert.ok(outputs.every((entry) => entry.data.original.includes("Another public paragraph.")));
      const tool = f.session.messages.find((message) => message.role === "toolResult");
      assert.deepEqual(tool.content, f.results[0].content);
      assert.deepEqual(tool.details, f.results[0].details);
      // Pi does not persist structuredContent on a ToolResultMessage. Observe the
      // actual execution result instead; the adapter must not rewrite that either.
      assert.deepEqual(f.returned[0], f.results[0]);
      assert.deepEqual(f.observed[0].structuredContent, f.results[0].structuredContent);
      for (const request of f.requests.filter((request) => direction(request) !== "main")) {
        assert.equal(request.messages.length, 2);
        assert.ok(!request.tools?.length);
        assert.ok(!JSON.stringify(request).includes("PRIVATE synthetic child reasoning"));
      }
      const main = f.requests.filter((request) => direction(request) === "main");
      assert.equal(main.length, 2, "Display adds no follow-up turn");
      assert.ok(
        main[1].messages.some((message) => message.role === "tool" && textOf(message).startsWith("ORIGINAL RESULT:")),
      );
      assert.ok(!JSON.stringify(main).includes("展示专用"));
      assert.ok(!JSON.stringify(f.session.messages).includes("展示专用"));
      const before = f.requests.length,
        sessionFile = f.manager.getSessionFile();
      await f.open(f.SessionManager.open(sessionFile));
      assert.equal(cards(f.manager, "output").length, tasks.length, "Cards persist outside model context");
      await f.session.reload();
      await f.session.prompt("Continue after resume and reload.");
      assert.equal(f.requests.length, before + 1, "Resume/reload does not retranslate historical tools");
      assert.ok(!JSON.stringify(f.requests.at(-1)).includes("展示专用"));
      assert.deepEqual(f.errors, []);
    },
  );

test(
  "real Pi nested executeTool subagent: public nested IDs associate cards without adding tool-result context",
  options,
  async (t) => {
    const f = await fixture(t, { nested: true });
    await f.session.prompt("Run the nested fixture.");
    assert.equal(f.executed.length, 1);
    assert.match(f.executed[0].task, /^Please check/);
    const [entry] = cards(f.manager, "output");
    assert.equal(entry.data.subagent.parentToolCallId, "subagent-call");
    assert.match(entry.data.subagent.toolCallId, /^subagent-call\/\d+$/);
    assert.equal(f.session.messages.filter((message) => message.role === "toolResult").length, 1);
    assert.ok(!JSON.stringify(f.requests.filter((request) => direction(request) === "main")).includes("展示专用"));
    assert.deepEqual(f.errors, []);
  },
);

for (const kind of ["input", "output"])
  test(
    `real Pi ${kind} translator failure ${kind === "input" ? "blocks the batch before execute" : "retains every original tool result"}`,
    options,
    async (t) => {
      const f = await fixture(t, { mode: "parallel", failInput: kind === "input", failOutput: kind === "output" });
      await f.session.prompt("Run a failing fixture.");
      if (kind === "input") {
        assert.equal(f.executed.length, 0);
        assert.ok(f.session.messages.some((message) => message.role === "toolResult" && message.isError));
        assert.match(JSON.stringify(f.session.messages), /Subagent NOT dispatched/);
      } else {
        assert.equal(f.executed.length, 1);
        const tool = f.session.messages.find((message) => message.role === "toolResult");
        assert.deepEqual(tool.content, f.results[0].content);
        assert.ok(cards(f.manager, "output").every((entry) => entry.data.status === "failed"));
      }
      assert.deepEqual(f.errors, []);
    },
  );

// Pi refuses a reload while the run that prepares the batch streams.
for (const boundary of ["shortcut", "abort", "dispose"])
  test(`real Pi ${boundary} cancels pending subagent input before dispatch`, options, async (t) => {
    const f = await fixture(t, { mode: "chain", hold: "input" });
    const pending = f.session.prompt("Run a held fixture.");
    await f.started.promise;
    if (boundary !== "dispose") await assert.rejects(f.session.reload(), /Wait for the current response to finish/);
    if (boundary === "shortcut") await f.cancel();
    else if (boundary === "dispose") f.session.dispose();
    else await f.session[boundary]();
    f.release.resolve();
    await pending;
    assert.equal(f.executed.length, 0);
    assert.ok(!cards(f.manager, "input").some((entry) => entry.data.status === "translated"));
    if (boundary !== "dispose") {
      await f.disconnected.promise;
      await f.session.prompt("Continue after cancellation.");
      assert.equal(f.session.getLastAssistantText(), "主任务完成。");
    }
    assert.deepEqual(f.errors, []);
  });

test(
  "real Pi headless abort retains completed child reports, including siblings still waiting for translation",
  options,
  async (t) => {
    const f = await fixture(t, { mode: "parallel", hold: "output" });
    const pending = f.session.prompt("Run the completed reports fixture.");
    await f.started.promise;
    let idle = false;
    const aborted = f.session.abort().then(() => {
      idle = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(idle, false);
    f.release.resolve();
    await Promise.all([pending, aborted]);
    assert.deepEqual(
      cards(f.manager, "output").map((entry) => entry.data.status),
      ["translated", "translated"],
    );
    assert.equal(f.requests.filter((request) => direction(request) === "output").length, 2);
    const tool = f.session.messages.find((message) => message.role === "toolResult");
    assert.deepEqual(tool.content, f.results[0].content);
    assert.deepEqual(tool.details, f.results[0].details);
    await f.session.prompt("Continue after the interrupted tool boundary.");
    assert.ok(!JSON.stringify(f.requests.filter((request) => direction(request) === "main")).includes("展示专用"));
    assert.deepEqual(f.errors, []);
  },
);

test(
  "real Pi shortcut cancels all pending subagent output without changing model-visible results",
  options,
  async (t) => {
    const f = await fixture(t, { mode: "parallel", hold: "output" });
    const pending = f.session.prompt("Run a held output fixture.");
    await f.started.promise;
    await f.cancel();
    f.release.resolve();
    await pending;
    await f.disconnected.promise;
    assert.equal(
      f.requests.filter((request) => direction(request) === "output").length,
      1,
      "Do not start the batch's remaining display translations after cancellation",
    );
    const tool = f.session.messages.find((message) => message.role === "toolResult");
    assert.deepEqual(tool.content, f.results[0].content);
    assert.deepEqual(tool.details, f.results[0].details);
    assert.deepEqual(
      cards(f.manager, "output").map((entry) => entry.data.status),
      ["cancelled"],
    );
    assert.deepEqual(f.errors, []);
  },
);

for (const kind of ["input", "output"])
  test(
    `real Pi session replacement cancels subagent ${kind} and blocks late writes into the new session`,
    options,
    async (t) => {
      const f = await fixture(t, { hold: kind, mode: "parallel" });
      f.runtime = new f.AgentSessionRuntime(f.session, f.services, ({ sessionManager, sessionStartEvent }) =>
        f.open(sessionManager, sessionStartEvent),
      );
      const old = f.session,
        pending = old.prompt("Run a held replacement fixture.");
      await f.started.promise;
      await f.runtime.newSession();
      const count = f.requests.length;
      f.release.resolve();
      await pending;
      await f.disconnected.promise;
      assert.notEqual(f.session, old);
      assert.equal(f.session, f.runtime.session);
      assert.equal(f.requests.length, count, "Late completion cannot start another batch item");
      assert.equal(cards(f.manager).length, 0);
      assert.equal(f.executed.length, kind === "input" ? 0 : 1);
      await f.session.prompt("Continue in the replacement session.");
      assert.equal(f.session.getLastAssistantText(), "主任务完成。");
      assert.deepEqual(f.errors, []);
    },
  );

test(
  "real Pi process bypass skips subagent hooks/renderers/config as well as normal translation",
  options,
  async (t) => {
    const f = await fixture(t, { bypass: true });
    await f.session.prompt("Run unchanged with bypass.");
    assert.equal(f.executed.length, 1);
    assert.equal(f.executed[0].task, f.plan.task);
    assert.ok(f.requests.every((request) => direction(request) === "main"));
    assert.equal(cards(f.manager).length, 0);
    const extension = f.resourceLoader.getExtensions().extensions.find((extension) => extension.path === entryPath);
    assert.equal(extension.handlers.size, 0);
    assert.equal(extension.entryRenderers.size, 0);
    assert.deepEqual(f.errors, []);
  },
);
