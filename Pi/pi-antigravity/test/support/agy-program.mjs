import { spawn } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runCommand } from "./agy-commands.mjs";
import { answer, AgyData, prompt as promptStep, RUNNING, toolCall } from "./agy-data.mjs";

// `agy` for tests: it speaks ACP as AGY 1.6.4 does and plays the scenario in the file it is given.

const [, , scenarioFile, ...argv] = process.argv;
const scenario = JSON.parse(readFileSync(scenarioFile, "utf8"));
const { version = "1.6.1" } = scenario;
const flag = (name) => argv[argv.indexOf(name) + 1];
const profile = argv.includes("--agent") ? "strict" : "orchestration";

const readLog = () =>
  readFileSync(scenario.log, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
const log = (method, params = {}) =>
  appendFileSync(
    scenario.log,
    `${JSON.stringify({ method, params, profile, pid: process.pid, home: process.env.HOME })}\n`,
  );

if (argv[0] !== "acp") {
  const command = argv.join(" ");
  log("cli", { command });
  const { stdout = "", stderr = "", code = 0 } = await runCommand(command, { version, answers: scenario.cli });
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  process.exit(code);
}

if (scenario.failStrict && profile === "strict") {
  process.stderr.write("mock strict carrier failed\n");
  process.exit(2);
}

const WORKFLOWS = ["swarm", "boost", "teamwork", "goal", "schedule", "browser", "grill-me"];
const OFFERED = { strict: ["compact", "plan", "learn", "usage"] };
OFFERED.orchestration = [...WORKFLOWS, ...OFFERED.strict];
/** What AGY lists; a command is a name, or all AGY says of one. Null in a scenario: it lists nothing. */
const commands = scenario.commands?.[profile] === undefined ? OFFERED[profile] : scenario.commands[profile];
const sessions = new Map();
/** Sessions AGY closed by itself: only opening one again brings it back. */
const closed = new Set();
const running = new Map();
const pendingForks = new Map();
let sessionCount = 0;
let hung = false;
/** Answers to what this agy has asked Pi. */
const waiting = new Map();
/** How many times opening a conversation fails because its database is busy. */
let lockedCalls = scenario.locked ?? 0;

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const update = (sessionId, payload) => {
  if (payload.sessionUpdate === "current_mode_update") stateOf(sessionId).mode = payload.currentModeId;
  send({ method: "session/update", params: { sessionId, update: payload } });
  if (payload.sessionUpdate === "available_commands_update") log("sent", payload);
};
/** The message of AGY's that is being written, by which a fork can be made after it. */
let messageCount = 0;
const say = (sessionId, text) =>
  update(sessionId, {
    sessionUpdate: "agent_message_chunk",
    messageId: `message-${messageCount}`,
    content: { type: "text", text },
  });

const data = new AgyData(
  join(profile === "strict" ? flag("--gemini-dir") : join(process.env.HOME, ".gemini"), "antigravity-cli"),
);
/** With `database`, conversations are stored as AGY does: a prompt when it arrives, a tool call with its result. */
const store = (sessionId, step) => (scenario.database && step ? data.write(sessionId, step) : undefined);

log("spawn", { argv, env: process.env });

/** Something AGY starts that does not end when it is asked to. */
if (scenario.helper) {
  const { stdout } = spawn(
    process.execPath,
    ["-e", "process.on('SIGTERM', () => {}); console.log('ready'); setInterval(() => {}, 1_000);"],
    {
      stdio: ["ignore", "pipe", "ignore"],
    },
  ).on("spawn", function started() {
    stdout.once("data", () => log("helper", { pid: this.pid }));
  });
}

const OPTIONS = {
  model: ["gemini-4-neon", "gemini-4-hydrogen"],
  thought_level: ["low", "medium", "high", "xhigh"],
  mode: ["default", "accept-edits", "auto", "plan"],
};

const configOptions = (state) =>
  Object.entries(OPTIONS).map(([id, values]) => ({
    id,
    currentValue: state[id],
    options: (scenario.options?.[id] ?? values).map((value) => ({ value })),
  }));

const stateOf = (sessionId) => {
  if (!sessions.has(sessionId))
    sessions.set(sessionId, { model: "gemini-4-neon", thought_level: "high", mode: "default" });
  return sessions.get(sessionId);
};

function open(id, sessionId) {
  closed.delete(sessionId);
  const tier = { name: "Example Plan", id: "example-tier", upgradeUri: "" };
  send({
    id,
    result: { sessionId, configOptions: configOptions(stateOf(sessionId)), _meta: { antigravity: { tier } } },
  });
  const list = () =>
    update(sessionId, {
      sessionUpdate: "available_commands_update",
      availableCommands: commands.map((command) => (typeof command === "string" ? { name: command } : command)),
    });
  // AGY lists them just after it has answered.
  if (commands) setTimeout(list, scenario.listDelayMs ?? 5);
}

/** What AGY 1.6.1 says of a conversation it does not have (`gone`), or whose database another process holds (`locked`). */
function openFailure(method, sessionId) {
  const isGone = scenario.gone === true;
  const isLocked = !isGone && lockedCalls > 0;
  if (!isGone && !isLocked) return undefined;
  if (isLocked) lockedCalls--;
  if (method === "session/resume")
    return { code: -32603, message: `Failed to read session ${sessionId}; retry, or load it with session/load` };
  if (isGone) return { code: -32002, message: `Session not found: ${sessionId}` };
  return { code: -32603, message: `Failed to load session ${sessionId}: database is locked` };
}

async function play(sessionId, steps) {
  for (const { delayMs = 0, text, ...payload } of steps) {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    if (text !== undefined) say(sessionId, text);
    if (payload.sessionUpdate) update(sessionId, payload);
  }
}

/** Pi's tools: a carrier has their server in its home, the other profile gets it with the session. */
function bridgeOf(sessionId) {
  if (profile === "strict")
    return JSON.parse(readFileSync(join(flag("--gemini-dir"), "config", "mcp_config.json"), "utf8")).mcpServers[
      "pi-bridge"
    ];
  const { url, headers } = stateOf(sessionId).mcpServers[0];
  return { url, headers: Object.fromEntries(headers.map(({ name, value }) => [name, value])) };
}

/** Calls a tool of Pi's over HTTP, as AGY does. */
async function callTool(sessionId, name, args, signal) {
  const { url, headers } = bridgeOf(sessionId);
  const rpc = async (method, params, id) => {
    const response = await fetch(url, {
      method: "POST",
      signal,
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", ...(id === undefined ? {} : { id }), method, params }),
    });
    const text = await response.text();
    const frames = text.startsWith("{")
      ? [JSON.parse(text)]
      : text.split("\n").flatMap((line) => (line.startsWith("data:") ? [JSON.parse(line.slice(5))] : []));
    return frames.find((frame) => frame.id === id)?.result;
  };
  const clientInfo = { name: "agy", version };
  await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo }, 1);
  await rpc("notifications/initialized", {});
  const { tools = [] } = (await rpc("tools/list", {}, 2)) ?? {};
  log("bridge/tools", { names: tools.map((tool) => tool.name) });
  const _meta = { "antigravity.google/conversation_id": sessionId };
  const result = await rpc("tools/call", { name, arguments: args, _meta }, 3);
  return (result?.content ?? []).map((block) => block.text ?? "").join("");
}

const PERMISSION = "session/request_permission";
/** What AGY 1.6.4 offers for everything but the use of the computer. */
const CHOICES = [
  { optionId: "allow", name: "Allow", kind: "allow_once" },
  { optionId: "deny", name: "Deny", kind: "reject_once" },
];
let nextCall = 0;
let nextRequest = 0;

/** A call as AGY 1.6.4 writes it, in its news and in a request for permission: with the arguments under two names. */
const callOf = ({ args = {}, ...call }) => ({ toolCallId: `call_${++nextCall}`, args, ...call, rawInput: args });

/** Its verdict, which it gives in these two modes for every call it asks about, also when nothing singles it out. */
function verdictOf(sessionId, trigger = { type: "default_fallback" }) {
  const { mode } = stateOf(sessionId);
  if (mode !== "accept-edits" && mode !== "auto") return {};
  return { _meta: { antigravity: { autoReview: { decision: "escalated", mode, trigger } } } };
}

/** A scenario says only what is different from the usual request. */
const permissionParams = (sessionId, { toolCall, options = CHOICES, trigger, ...others }) => ({
  toolCall: { sessionUpdate: "tool_call", status: "pending", ...callOf(toolCall) },
  options,
  ...verdictOf(sessionId, trigger),
  ...others,
});

function askClient(sessionId, { id = `ask-${++nextRequest}`, method, params, cancel, repeat }) {
  const asked = method === PERMISSION ? permissionParams(sessionId, params) : params;
  const request = { id, method, params: { sessionId, ...asked } };
  if (repeat) process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...request })}\n`.repeat(2));
  else send(request);
  if (cancel) setTimeout(() => send({ method: "$/cancel_request", params: { requestId: id } }), 50);
  return new Promise((resolve) => waiting.set(id, resolve));
}

async function askPermission(sessionId, params) {
  const { result } = await askClient(sessionId, { method: PERMISSION, params });
  return result.outcome.optionId ?? result.outcome.outcome;
}

/** The first script for this prompt that no process has played yet. */
function nextScript(asked) {
  const played = readLog().flatMap(({ method, params }) =>
    method === "played" && params.scene === scenario.scene ? [params.index] : [],
  );
  const index = (scenario.prompts ?? []).findIndex(
    ({ match }, at) => !played.includes(at) && (!match || asked.includes(match)),
  );
  if (index < 0) return { updates: [{ text: "ok" }] };
  log("played", { index, scene: scenario.scene });
  return scenario.prompts[index];
}

async function answerPrompt(id, { sessionId, prompt }) {
  const asked = prompt.map((block) => (block.type === "text" ? block.text : "")).join("\n");
  // A second prompt takes the answer over, and the first one ends, as with AGY's steering.
  running.get(sessionId)?.finish("end_turn");
  const script = nextScript(asked);
  messageCount++;
  const parent = pendingForks.get(sessionId);
  if (parent) {
    pendingForks.delete(sessionId);
    data.copy(parent, sessionId);
    data.truncate(sessionId, scenario.lazyForkThrough);
  }
  if (!script.unstored) store(sessionId, promptStep(undefined, asked));
  if (script.dies) process.exit(1);
  if (script.hangs) {
    hung = true;
    return;
  }
  const turn = {
    finish(stopReason) {
      if (running.get(sessionId) !== turn) return;
      running.delete(sessionId);
      send({ id, result: { stopReason, ...(script.usage ? { usage: script.usage } : {}) } });
      if (script.closes) closed.add(sessionId);
      if (stopReason !== "cancelled" && script.after) void play(sessionId, script.after);
    },
  };
  running.set(sessionId, turn);
  if (script.error) {
    running.delete(sessionId);
    return send({ id, error: script.error });
  }
  const callAndSay = async ({ name, arguments: args, tokens, hangUpMs }) => {
    store(sessionId, answer(tokens));
    const declared = `mcp_pi-bridge_${name}`;
    const { rawInput, ...call } = callOf({ name: declared, title: `Run ${declared}`, kind: "other", args });
    const tell = (status, news) =>
      update(sessionId, { sessionUpdate: "tool_call_update", ...call, rawInput, status, ...news });
    tell("in_progress", { sessionUpdate: "tool_call" });
    tell("pending", verdictOf(sessionId));
    const permission = await askPermission(sessionId, { toolCall: call });
    if (running.get(sessionId) !== turn) return;
    if (permission !== "allow") return tell("failed", { rawOutput: `user denied permission: ${permission}` });
    tell("in_progress");
    const idx = store(sessionId, toolCall(RUNNING));
    const signal = hangUpMs ? AbortSignal.timeout(hangUpMs) : undefined;
    const text = await callTool(sessionId, name, args, signal).catch((error) => `BRIDGE-ERROR:${error.message}`);
    store(sessionId, { ...toolCall(), idx });
    if (running.get(sessionId) !== turn) return;
    tell("completed", { rawOutput: text, content: [{ type: "content", content: { type: "text", text } }] });
    say(sessionId, `TOOL:${name}:${text}\n`);
  };
  if (script.swarm) data.swarm(sessionId, script.swarm, { title: script.swarmTitle });
  await play(sessionId, script.first ?? []);
  for (const request of script.permissions ?? []) {
    const permission = await askPermission(sessionId, request);
    if (running.get(sessionId) !== turn) return;
    say(sessionId, `PERMISSION:${permission}\n`);
  }
  for (const group of script.requests ?? []) {
    const answers = [group].flat().map((request) => askClient(sessionId, request));
    if (script.finishPending) return turn.finish(script.finishPending);
    await Promise.all(answers);
    if (running.get(sessionId) !== turn) return;
  }
  // Calls in a list of their own are made at the same time.
  for (const calls of script.callTools ?? []) {
    await Promise.all([calls].flat().map(callAndSay));
    if (running.get(sessionId) !== turn) return;
  }
  await play(sessionId, script.updates ?? []);
  if (script.hold) return;
  const steps = script.tokens === null ? [] : [script.tokens ?? {}].flat();
  const storeSteps = () => steps.forEach((tokens) => store(sessionId, answer(tokens)));
  if (script.lateMs) setTimeout(storeSteps, script.lateMs);
  else storeSteps();
  return turn.finish(script.stopReason ?? "end_turn");
}

const notFound = (id, sessionId) => send({ id, error: { code: -32002, message: `Session not found: ${sessionId}` } });

const HANDLERS = {
  initialize: async (id) => {
    await new Promise((resolve) => setTimeout(resolve, scenario.startDelayMs ?? 0));
    const append = scenario.promptAppend === false ? {} : { systemPrompt: { append: true } };
    send({
      id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: "agy", version },
        agentCapabilities: {
          loadSession: true,
          sessionCapabilities: { resume: {}, load: {}, fork: {}, close: {}, list: {} },
          _meta: { antigravity: { tier: true, ...append, autoReview: true } },
        },
      },
    });
  },
  "session/new": (id, { mcpServers }) =>
    setTimeout(() => {
      const sessionId = `${profile}-${process.pid}-${++sessionCount}`;
      stateOf(sessionId).mcpServers = mcpServers;
      open(id, sessionId);
    }, scenario.openDelayMs ?? 0),
  "session/resume": (id, { sessionId, mcpServers }) => {
    const error = openFailure("session/resume", sessionId);
    if (error) return send({ id, error });
    stateOf(sessionId).mcpServers = mcpServers;
    return open(id, sessionId);
  },
  "session/load": async (id, { sessionId }) => {
    const error = openFailure("session/load", sessionId);
    if (error) return send({ id, error });
    await play(sessionId, scenario.replay ?? []);
    return open(id, sessionId);
  },
  "session/fork": (id, { sessionId }) => {
    const forked = `${sessionId}-fork-${++sessionCount}`;
    if (scenario.lazyForkThrough !== undefined) pendingForks.set(forked, sessionId);
    else data.copy(sessionId, forked);
    open(id, forked);
  },
  "session/close": (id, { sessionId }) => {
    sessions.delete(sessionId);
    send({ id, result: {} });
  },
  "session/list": (id) => send({ id, result: { sessions: [] } }),
  "session/set_config_option": (id, { sessionId, configId, value }) => {
    if (closed.has(sessionId)) return notFound(id, sessionId);
    stateOf(sessionId)[configId] = value;
    send({ id, result: { configOptions: configOptions(stateOf(sessionId)) } });
    // AGY tells of a mode also when it was just asked for it.
    if (configId === "mode") update(sessionId, { sessionUpdate: "current_mode_update", currentModeId: value });
    return undefined;
  },
  "session/cancel": (_id, { sessionId }) => {
    if (!scenario.ignoreCancel) running.get(sessionId)?.finish("cancelled");
  },
  "session/prompt": (id, params) =>
    closed.has(params.sessionId) ? notFound(id, params.sessionId) : void answerPrompt(id, params),
};

/** Ends without an answer at the first request of this kind, whichever process gets it. */
function diesAt(method) {
  if (scenario.diesOnceAt !== method || readLog().some((entry) => entry.method === "died")) return false;
  log("died");
  process.exit(1);
}

function receive({ id, method, params = {}, result, error }) {
  if (hung) return;
  if (!method) {
    log("response", { id, result, error });
    waiting.get(id)?.({ result, error });
    waiting.delete(id);
    return;
  }
  log(method, params);
  diesAt(method);
  if (HANDLERS[method]) HANDLERS[method](id, params);
  else send({ id, error: { code: -32601, message: method } });
}

let buffer = "";
process.stdin.setEncoding("utf8").on("data", (chunk) => {
  const lines = `${buffer}${chunk}`.split("\n");
  buffer = lines.pop();
  for (const line of lines.filter(Boolean)) receive(JSON.parse(line));
});
