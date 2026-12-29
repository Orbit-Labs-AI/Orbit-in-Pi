/**
 * How long Pi Metrics takes in this working tree, beside a Git reference: `npm run bench`, or with
 * `BENCH_BASE_REF=<ref>` (default `origin/main`). Each side runs in a process of its own, on Pi's own session manager,
 * models and prices, and both have to come to the same figures.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import "../../../scripts/pi/register.mjs";
// From an agent's shell, the made-up sessions would report their made-up costs to the session of that agent.
import "../../../scripts/pi/isolate.mjs";

const AGENT_EVENT = "orbit.pi-metrics.agent.v1";
const CLAUDE = { provider: "anthropic", id: "claude-sonnet-4-5", api: "anthropic-messages" };
const ANTIGRAVITY = { provider: "antigravity", id: "gemini-4-neon", api: "agy-bridge" };
const PRICES = { input: 3e-6, output: 15e-6, cacheRead: 0.3e-6, cacheWrite: 3.75e-6 };
const SYSTEM = {
  role: "system",
  content: "",
  sections: {
    preamble: "You are Pi, an expert coding agent.",
    rules: "Keep edits small.",
    project_context: '<project_instructions path="/global/AGENTS.md">Run the tests.</project_instructions>',
    skills: "<available_skills><skill><name>rex</name><description>Panes</description></skill></available_skills>",
    rex_terminal: "Running in a Rex pane.",
  },
  toolsAdded: ["read", "bash"].map((name) => ({ name, description: `The ${name} tool` })),
};
const STREAM = [
  ["thinking_delta", "Looking at how the totals are added up over the whole session…"],
  ["text_delta", "The figures agree. "],
  ["toolcall_delta", '{"path":"src/engine.ts"}'],
];

function reply(turn, model, stopReason = "stop") {
  const usage = { input: 1800 + 15 * turn, output: 160, cacheRead: 12_000 + 80 * turn, cacheWrite: turn % 4 ? 0 : 400 };
  // Antigravity reports no price, so that every reply has to be estimated.
  const cost = Object.fromEntries(
    Object.entries(usage).map(([key, count]) => [key, model === CLAUDE ? count * PRICES[key] : 0]),
  );
  const sum = (amounts) => Object.values(amounts).reduce((total, amount) => total + amount, 0);
  return {
    role: "assistant",
    content: [
      { type: "thinking", thinking: `Step ${turn}.` },
      { type: "text", text: `Turn ${turn} is done.` },
    ],
    provider: model.provider,
    model: model.id,
    api: model.api,
    usage: { ...usage, reasoning: 50, totalTokens: sum(usage), cost: { ...cost, total: sum(cost) } },
    stopReason,
    timestamp: 1_700_000_000_000 + 1000 * turn,
  };
}

/** The extension of one tree in a session of its own. */
class Bench {
  static async open(extension, { model = CLAUDE, mode = "tui" } = {}) {
    const { AgentSession, ModelRuntime, SessionManager } = await import("@earendil-works/pi-coding-agent");
    const { recordingContext, recordingPi } = await import("../../../scripts/pi/testkit/extension-api.mjs");
    const runtime = await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, modelsPath: null });
    const bench = new Bench();
    bench.model = model;
    bench.sm = SessionManager.inMemory("/tmp/project");
    bench.listeners = new Map();
    bench.host = recordingPi({
      events: {
        on: (channel, listener) => (bench.listeners.set(channel, listener), () => bench.listeners.delete(channel)),
        emit: () => undefined,
      },
      appendEntry: (type, data) => bench.sm.appendCustomEntry(type, data),
      getActiveTools: () => ["read", "bash", "codemode"],
      getAllTools: () => ["read", "bash", "codemode"].map((name) => ({ name, description: name, exposure: "direct" })),
      getCommands: () => [],
      getFlag: () => false,
      getSettings: () => ({ codemode: { mode: "hybrid" }, compaction: { enabled: true, reserveTokens: 16_384 } }),
      getThinkingLevel: () => "high",
    });
    const { ctx, record } = recordingContext("/tmp/project", {
      mode,
      hasUI: mode === "tui",
      model: { ...model, contextWindow: 200_000 },
      thinkingLevel: "high",
      sessionManager: bench.sm,
      modelRegistry: {
        getAll: () => runtime.getModels(),
        getModelsOfType: (type) => runtime.getModelsOfType(type),
        find: (provider, id) => runtime.getModel(provider, id),
        isUsingOAuth: () => false,
        getProvider: () => undefined,
      },
      getContextUsage: () =>
        AgentSession.prototype.getContextUsage.call({ sessionManager: bench.sm, _limitsModel: () => ctx.model }),
    });
    ctx.ui.theme.getThinkingBorderColor = () => (text) => text;
    ctx.ui.setWorkingIndicator = ctx.ui.setWorkingMessage = () => undefined;
    ctx.ui.setFooter = (factory) => {
      bench.footer = factory?.(
        { mode: "fullscreen", terminal: { rows: 48, columns: 180 }, requestRender: () => undefined },
        ctx.ui.theme,
        {
          onBranchChange: () => () => undefined,
          getGitBranch: () => "main",
          getExtensionStatuses: () => new Map([["lsp", "LSP: idle"]]),
        },
      );
    };
    Object.assign(bench, { ctx, notices: record.notices });
    extension(bench.host.pi);
    await bench.emit("session_start");
    return bench;
  }

  emit(name, data = {}) {
    return this.host.emit(name, { type: name, ...data }, this.ctx);
  }

  draw() {
    this.footer?.render(180);
  }

  /** A prompt, a reply in twelve pieces, and with every fourth one a tool. */
  async turn(turn, messages) {
    const user = { role: "user", content: `Turn ${turn}: look again`, timestamp: 1000 * turn };
    await this.emit("before_agent_start", { systemPrompt: SYSTEM.sections.preamble, systemPromptOptions: {} });
    await this.emit("agent_start");
    this.sm.appendMessage(user);
    // Pi hands extensions copies, so nothing can be known by its identity.
    if (messages) messages.splice(0, 1, { ...SYSTEM });
    messages?.push({ ...user });
    await this.emit("context_with_system", { messages: messages ?? [] });
    this.draw();
    for (let piece = 0; piece < 12; piece++) {
      const [type, delta] = STREAM[piece % STREAM.length];
      await this.emit("message_update", { message: reply(turn, this.model), assistantMessageEvent: { type, delta } });
      if (piece % 5 === 4) this.draw();
    }
    const message = reply(turn, this.model, turn % 4 ? "stop" : "toolUse");
    await this.answer(message);
    messages?.push({ ...message });
    if (message.stopReason === "toolUse") messages?.push(await this.tool(`call-${turn}`));
    await this.settle();
  }

  async answer(message) {
    await this.emit("message_end", { message });
    return this.sm.appendMessage(message);
  }

  async tool(toolCallId) {
    const call = { toolCallId, toolName: "read" };
    await this.emit("tool_execution_start", { ...call, args: {} });
    await this.emit("tool_execution_end", { ...call, result: {}, isError: false });
    const result = {
      role: "toolResult",
      ...call,
      content: [{ type: "text", text: "ok" }],
      isError: false,
      timestamp: 1,
    };
    this.sm.appendMessage(result);
    return { ...result };
  }

  async settle() {
    await this.emit("agent_end");
    await this.emit("agent_settled", { aborted: false });
    this.draw();
  }

  async close() {
    await this.host.commands.get("metrics").handler("", this.ctx);
    const summary = this.notices.at(-1)?.message ?? "";
    await this.emit("session_shutdown");
    return {
      entries: this.sm.getEntries().filter(({ type }) => type === "custom").length,
      requests: /(\d+) recorded requests/.exec(summary)?.[1],
      usage: summary.split("\n").find((line) => line.startsWith("IN ")),
    };
  }
}

const timed = async (work) => {
  const start = performance.now();
  await work();
  return performance.now() - start;
};

const session = (turns, options = {}) => ({
  async run(extension) {
    const bench = await Bench.open(extension, options);
    const messages = options.mode === "json" ? undefined : [{ ...SYSTEM }];
    const ms = await timed(async () => {
      for (let turn = 0; turn < turns; turn++) await bench.turn(turn, messages);
    });
    return { ms, turns, ...(await bench.close()) };
  },
});

/** Fifty agents with four requests each, reported on the event bus and again in the details of their tools. */
const agents = {
  async run(extension) {
    const bench = await Bench.open(extension);
    for (let turn = 0; turn < 500; turn++) {
      await bench.emit("agent_start");
      await bench.emit("context_with_system", { messages: [] });
      await bench.answer(reply(turn, CLAUDE));
      await bench.settle();
    }
    await bench.emit("agent_start");
    await bench.emit("context_with_system", { messages: [] });
    const anchorId = await bench.answer(reply(500, CLAUDE, "toolUse"));
    const ms = await timed(async () => {
      for (let agent = 0; agent < 50; agent++) {
        const call = { toolCallId: `swarm-${agent}`, toolName: "subagent" };
        await bench.emit("tool_execution_start", { ...call, args: {} });
        const piMetrics = [];
        for (let request = 0; request < 4; request++) {
          const started = {
            version: 1,
            source: "swarm",
            agentId: `worker-${agent}`,
            requestId: `request-${agent}-${request}`,
            sessionId: bench.sm.getSessionId(),
            anchorId,
            toolCallId: call.toolCallId,
            sequence: 0,
            state: "running",
            provider: CLAUDE.provider,
            model: CLAUDE.id,
            timingBasis: "context_with_system",
            elapsedMs: 0,
            ttftMs: null,
            responseMs: null,
            outputTokens: null,
            reasoningTokens: null,
            stopReason: null,
          };
          const answering = { ...started, sequence: 1, elapsedMs: 320, ttftMs: 320 };
          const times = { state: "complete", elapsedMs: 1820, responseMs: 1820 };
          const ended = {
            ...answering,
            ...times,
            sequence: 2,
            outputTokens: 250,
            reasoningTokens: 40,
            stopReason: "stop",
          };
          for (const report of [started, answering, ended]) bench.listeners.get(AGENT_EVENT)(report);
          piMetrics.push(ended);
          await bench.emit("tool_execution_update", { ...call, partialResult: { details: { piMetrics } } });
        }
        await bench.emit("tool_execution_end", { ...call, result: { details: { piMetrics } }, isError: false });
        if (agent % 5 === 0) bench.draw();
      }
      bench.draw();
    });
    await bench.settle();
    return { ms, ...(await bench.close()) };
  },
};

/** One script that calls 200 tools and 50 models, ten at a time. */
const script = {
  async run(extension) {
    const bench = await Bench.open(extension);
    await bench.emit("agent_start");
    await bench.emit("context_with_system", { messages: [] });
    await bench.answer(reply(0, CLAUDE, "toolUse"));
    const root = { toolCallId: "script", toolName: "codemode" };
    const nested = (n) => ({ toolCallId: `script/${n}`, toolName: "read", parentToolCallId: "script" });
    const calls = [];
    const listed = () => ({ details: { calls: calls.map((call) => ({ ...call })) } });
    const ms = await timed(async () => {
      await bench.emit("tool_execution_start", { ...root, args: { code: "await Promise.all(…)" } });
      for (let n = 0; n < 200; n++) {
        await bench.emit("tool_execution_start", { ...nested(n), args: {} });
        if (n < 50) {
          calls.push({ id: `script/models/${n}`, name: "models.classify", args: "a/model", status: "running" });
          await bench.emit("tool_execution_update", { ...root, partialResult: listed() });
        }
        if (n >= 10) await bench.emit("tool_execution_end", { ...nested(n - 10), result: {}, isError: false });
        if (n % 4 === 0) bench.draw();
      }
      for (let n = 190; n < 200; n++)
        await bench.emit("tool_execution_end", { ...nested(n), result: {}, isError: false });
      for (const call of calls) {
        Object.assign(call, { status: "ok", durationMs: 240, cost: 0.0004 });
        await bench.emit("tool_execution_update", { ...root, partialResult: listed() });
      }
      const { usage } = reply(1, CLAUDE);
      await bench.emit("tool_execution_end", { ...root, result: { ...listed(), usage }, isError: false });
    });
    await bench.settle();
    return { ms, ...(await bench.close()) };
  },
};

const summary = {
  async run(extension) {
    const bench = await Bench.open(extension);
    for (let turn = 0; turn < 1000; turn++) await bench.turn(turn);
    const { handler } = bench.host.commands.get("metrics");
    const ms = await timed(async () => {
      for (let run = 0; run < 25; run++) await handler("", bench.ctx);
    });
    return { ms: ms / 25, ...(await bench.close()) };
  },
};

const WORKLOADS = {
  "100 turns, with a footer and a growing context": session(100),
  "1,000 turns, with a footer and a growing context": session(1000),
  "1,000 turns of Antigravity, whose prices are estimated": session(1000, { model: ANTIGRAVITY }),
  "5,000 turns of a JSON run": session(5000, { mode: "json" }),
  "50 agents that report 4 requests each": agents,
  "a script that calls 200 tools and 50 models": script,
  "/metrics in a session of 1,000 turns": summary,
};
/** A single run of a short workload is mostly the noise of timers and memory. */
const RUNS = 5;

async function measure(tree) {
  const { default: extension } = await import(pathToFileURL(join(tree, "index.ts")).href);
  await session(15).run(extension);
  const results = {};
  for (const [name, workload] of Object.entries(WORKLOADS)) {
    const runs = [];
    do runs.push(await workload.run(extension));
    while (runs.length < RUNS && runs[0].ms < 500);
    results[name] = runs.sort((a, b) => a.ms - b.ms)[Math.floor(runs.length / 2)];
  }
  return results;
}

/** The package of a Git reference, with the shared core it links if it has one. */
function checkout(ref, target) {
  const git = (...args) => execFileSync("git", args, { cwd: import.meta.dirname, maxBuffer: 256 * 1024 * 1024 });
  const top = git("rev-parse", "--show-toplevel").toString().trim();
  const paths = ["Pi/pi-metrics", "Pi/kit"].filter((path) => git("-C", top, "ls-tree", ref, path).length);
  execFileSync("tar", ["-x", "-C", target], { input: git("-C", top, "archive", ref, ...paths) });
  return join(target, "Pi/pi-metrics");
}

function report(ref, base, now) {
  const cell = (ms) => `${ms.toFixed(1)} ms`.padStart(11);
  console.log(`${"".padEnd(56)}${ref.padStart(11)}${"here".padStart(11)}`);
  for (const name of Object.keys(WORKLOADS)) {
    const { ms: _before, ...figures } = base[name];
    const { ms: _after, ...ours } = now[name];
    assert.deepEqual(ours, figures, name);
    console.log(`${name.padEnd(56)}${cell(base[name].ms)}${cell(now[name].ms)}`);
  }
}

const [worker] = process.argv.slice(2);
if (worker) {
  process.stdout.write(`\n${JSON.stringify(await measure(worker))}`);
  process.exit(0);
}
const ref = process.env.BENCH_BASE_REF || "origin/main";
const folder = mkdtempSync(join(tmpdir(), "pi-metrics-bench-"));
try {
  const results = [checkout(ref, folder), fileURLToPath(new URL("..", import.meta.url))].map((tree) => {
    const output = execFileSync(process.execPath, [import.meta.filename, tree], {
      encoding: "utf8",
      maxBuffer: 1 << 24,
    });
    return JSON.parse(output.slice(output.lastIndexOf("\n")));
  });
  report(ref, ...results);
} finally {
  rmSync(folder, { recursive: true, force: true });
}
