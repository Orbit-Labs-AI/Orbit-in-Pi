import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { says } from "../support/agy.mjs";
import { PiWithAgy } from "../support/pi.mjs";

const tool = (name, extra = {}) => ({
  name,
  label: name,
  description: `Does ${name}.`,
  parameters: { type: "object", properties: {} },
  execute: async () => ({ content: [{ type: "text", text: name }] }),
  ...extra,
});

/** Pi with a way to change its tools while a session runs. */
async function withTools(t, options = {}) {
  let api;
  const pi = await PiWithAgy.start(t, { ...options, extensions: [(extension) => void (api = extension)] });
  const add = (name, extra) => {
    api.registerTool(tool(name, extra));
    api.setActiveTools([...new Set([...api.getActiveTools(), name])]);
  };
  const drop = (name) => api.setActiveTools(api.getActiveTools().filter((other) => other !== name));
  return { pi, add, drop };
}

const order = (pi) => pi.agy.requests().map(({ method }) => method);

test("a tool scripts can call changes nothing for AGY: the same process, the same conversation", async (t) => {
  const { pi, add } = await withTools(t);
  await pi.ask("one");
  add("weather");
  await pi.ask("two");
  assert.equal(pi.agy.processes.length, 1);
  assert.deepEqual(pi.agy.prompts, ["one", "two"]);
});

test("what Pi changes in its prompt goes with the next message, once, and the conversation keeps the prompt it began with", async (t) => {
  const { pi, add } = await withTools(t);
  await pi.ask("one");
  const [prompt] = pi.agy.systemPrompts;
  add("weather", { promptSnippet: "Tells the weather of a city" });
  await pi.ask("two");
  await pi.ask("three");
  assert.match(pi.agy.prompts[1], /Updated system prompt section "tools"[^]*Tells the weather of a city[^]*\ntwo$/);
  assert.equal(pi.agy.prompts[2], "three");
  assert.ok(pi.agy.systemPrompts.every((text) => text === prompt));
  await pi.restart();
  await pi.ask("four");
  assert.equal(pi.agy.systemPrompts.at(-1), prompt, "also when another process opens it");
  assert.match(pi.agy.prompts[3], /^Updated system prompt section "tools"[^]*\nfour$/, "the tool went with the old Pi");
});

test("a tool only the model can call stands beside codemode: another process, the same conversation", async (t) => {
  const { pi, add, drop } = await withTools(t);
  const seen = () => pi.agy.requests("bridge/tools").at(-1).names;
  pi.agy.play({
    database: true,
    prompts: Array.from({ length: 3 }, () => ({ callTools: [{ name: "codemode", arguments: { code: "return 1" } }] })),
  });
  await pi.ask("one");
  assert.deepEqual(seen(), ["codemode"]);
  const { sessionId } = pi.agy.requests("session/prompt")[0];
  add("ask_user", { exposure: "model-only" });
  await pi.ask("two");
  assert.deepEqual(seen(), ["codemode", "ask_user"]);
  const methods = order(pi);
  assert.ok(methods.indexOf("session/close") < methods.indexOf("session/resume"), "only one process may go on with it");
  drop("ask_user");
  await pi.ask("three");
  assert.deepEqual(seen(), ["codemode"]);
  assert.deepEqual(
    pi.agy.requests("session/prompt").map((params) => params.sessionId),
    [sessionId, sessionId, sessionId],
  );
  assert.deepEqual(pi.agy.prompts, ["one", "two", "three"]);
});

test("with tools.codemodeOnly off AGY gets every tool of Pi's, in a conversation of its own", async (t) => {
  const { pi } = await withTools(t);
  await pi.ask("one");
  await pi.ask("/agy set tools.codemodeOnly off");
  pi.agy.play({
    database: true,
    prompts: [{ callTools: [{ name: "bash", arguments: { command: "echo direct" } }], updates: [says("Done.")] }],
  });
  await pi.ask("two");
  assert.deepEqual(pi.agy.requests("bridge/tools")[0].names, ["read", "bash", "codemode"]);
  assert.match(pi.answer, /TOOL:bash:direct/);
  assert.match(pi.agy.prompts[1], /\[user\]\none[^]*two$/, "AGY keeps an agent for good, so a new conversation starts");
});

test("a carrier that cannot start fails the turn, and AGY's own prompt and tools are not used instead", async (t) => {
  const pi = await PiWithAgy.start(t, { scenario: { failStrict: true } });
  await pi.ask("hello");
  assert.match(pi.replies[0].errorMessage, /codemode-only carrier could not start .*mock strict carrier failed/);
  assert.equal(
    pi.agy.processes.some(({ profile }) => profile === "orchestration"),
    false,
  );
  assert.deepEqual(readdirSync(join(pi.agentDir, "pi-antigravity", "acp-homes")), [], "its home is removed");
});

test("with acp.strictFallback on, the turn runs on AGY's own profile, with Pi's history, and says so", async (t) => {
  const pi = await PiWithAgy.start(t, { settings: { acp: { strictFallback: true } } });
  await pi.ask("one");
  await pi.restart({ failStrict: true });
  assert.equal(await pi.ask("two"), "ok");
  const { profile, params } = pi.agy
    .requests()
    .filter(({ method }) => method === "session/prompt")
    .at(-1);
  assert.equal(profile, "orchestration");
  assert.match(params.prompt[0].resource.text, /\[user\]\none/);
  assert.deepEqual(pi.agy.requests("session/resume"), [], "a conversation belongs to its profile");
  assert.match(pi.events.at(-1).text, /runs with AGY's own prompt and tools/);
});

test("an agy too old for Pi's prompt is not used: the turn asks for an update and opens no conversation", async (t) => {
  const pi = await PiWithAgy.start(t, { scenario: { promptAppend: false, version: "1.4.0" } });
  await pi.ask("hello");
  assert.match(pi.replies[0].errorMessage, /AGY 1\.4\.0 cannot take Pi's system prompt.*agy update/);
  assert.deepEqual(pi.agy.requests("session/new"), []);
  await pi.agy.ended();
});

test("the first session starts agy ahead without a conversation, the next one opens its conversation ahead", async (t) => {
  const pi = await PiWithAgy.start(t);
  await pi.asked("session/list");
  assert.deepEqual(pi.agy.requests("session/new"), [], "Pi's first prompt is not known yet");
  await pi.ask("one");
  await pi.runtime.newSession();
  await pi.asked("session/new", 2);
  await pi.ask("two");
  assert.equal(pi.agy.requests("session/new").length, 2, "the prompt goes into the conversation opened ahead");
  assert.equal(pi.agy.processes.length, 1);
  assert.deepEqual(pi.agy.prompts, ["one", "two"]);
});

test("another model starts no agy at all", async (t) => {
  const pi = await PiWithAgy.start(t, { model: "other/other-model" });
  pi.otherSays("hi");
  await pi.ask("hello");
  assert.deepEqual(pi.agy.requests(), []);
  await pi.use("antigravity-1/gemini-4-neon");
  await pi.asked("session/list");
});

test("two accounts run side by side, each in its own home with its own carrier", async (t) => {
  const accounts = ["antigravity-1", "antigravity-2"];
  const pi = await PiWithAgy.start(t, { accounts });
  await pi.ask("one");
  await pi.use("antigravity-2/gemini-4-neon");
  await pi.ask("two");
  const carriers = pi.agy.processes.map(({ home, params }) => [
    home,
    params.argv[params.argv.indexOf("--gemini-dir") + 1],
  ]);
  assert.deepEqual(
    carriers.map(([home]) => home),
    accounts.map((id) => pi.accountHome(id)),
  );
  assert.equal(new Set(carriers.map(([, folder]) => folder)).size, 2);
  assert.ok(
    carriers.every(([, folder]) => existsSync(join(folder, "config", "agents"))),
    "neither sweeps the other's",
  );
  const { env } = pi.agy.processes[0].params;
  assert.deepEqual(
    [env.AGY_GEMINI_DIR, env.REX_BLOCK, env.ANTIGRAVITY_SIDECAR_UI_TOKEN],
    [undefined, undefined, undefined],
  );
});

test("when Pi quits every agy ends, and nothing of the carriers stays behind", async (t) => {
  const pi = await PiWithAgy.start(t, { scenario: { ignoreCancel: true, prompts: [{ hold: true }] } });
  void pi.ask("one").catch(() => undefined);
  await pi.asked("session/prompt");
  await pi.close();
  await pi.agy.ended();
  await until(() => !readdirSync(join(pi.agentDir, "pi-antigravity", "acp-homes")).length, "the homes to go");
});
