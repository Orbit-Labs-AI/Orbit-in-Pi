import assert from "node:assert/strict";
import test from "node:test";
import { recordingContext, recordingPi } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { readJson, setEnv, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import antigravity from "../../src/extension.ts";

const offered = readJson(new URL("../support/agy-commands-1.6.1.json", import.meta.url));
const sdk = import.meta.resolve("@earendil-works/pi-coding-agent");
const { BUILTIN_SLASH_COMMANDS } = await import(new URL("./core/slash-commands.js", sdk).href);

async function registered(t, native = false) {
  const home = tempDir(t);
  const agent = writeFiles(home, {
    "pi-antigravity/config.json": { commands: { native }, accounts: { list: [{ id: "antigravity-1" }] } },
  });
  setEnv(t, { HOME: home, PI_CODING_AGENT_DIR: agent });
  const { pi, commands, providers, tools } = recordingPi();
  await antigravity(pi);
  const hub = commands.get("agy");
  const choices = async (prefix) => (await hub.getArgumentCompletions(prefix))?.map(({ label }) => label) ?? [];
  return { commands, choices, providers, tools, hub };
}

test("AGY's commands and views have a route under /agy unless they belong to Pi or AGY's standalone terminal", async (t) => {
  const { commands, choices, providers, tools } = await registered(t);
  assert.deepEqual([...commands.keys()], ["agy"]);
  assert.deepEqual([...providers.keys()], ["antigravity-1", "antigravity-2"]);
  assert.ok(providers.get("antigravity-1").models.length, "Pi can select a model before agy lists them");
  assert.match(providers.get("antigravity-2").name, /add account/);
  assert.equal(tools.size, 0);
  const routes = {
    "agy acp": "status",
    "agy agent": "agents",
    "agy plugin": "plugins",
    "agy login": "accounts login",
    "agy logout": "accounts logout",
    "/agents": "subagents",
  };
  const outside = new Set([
    "/model",
    "/resume", // Pi chooses the model and session.
    "/config",
    "agy help",
    "agy install",
    "agy update", // The standalone program's setup and help.
    "agy agentview",
    "agy server", // AGY's detached terminal sessions.
    "agy mic-serve",
    "/voice",
    "/record", // AGY's microphone.
  ]);
  const names = new Set([
    ...Object.values(offered.acp)
      .flat()
      .map((name) => `/${name}`),
    ...offered.cli.map((name) => `agy ${name}`),
    ...offered.views,
  ]);
  const root = await choices("");
  for (const name of names) {
    if (outside.delete(name)) continue;
    const [command, sub] = (routes[name] ?? name.replace(/^(?:agy |\/)/, "")).split(" ");
    assert.ok(root.includes(command), `${name} should be reachable as /agy ${command}`);
    if (sub) assert.ok((await choices(`${command} `)).includes(sub), name);
  }
  assert.deepEqual([...outside], [], "every exception still belongs to AGY");
});

test("native commands leave Pi's built-ins and sibling tools alone, and the hub still completes its arguments", async (t) => {
  const { commands, choices, hub } = await registered(t, true);
  const reserved = [...BUILTIN_SLASH_COMMANDS.map(({ name }) => name), "metrics", "mcp", "llama"];
  assert.deepEqual(
    reserved.filter((name) => commands.has(name)),
    [],
  );
  const aliases = [...offered.acp.orchestration.filter((name) => name !== "compact"), "btw", "diff", "artifact"];
  for (const name of aliases) assert.ok(commands.has(name), name);
  for (const [prefix, want] of [
    ["set acp.profile o", "orchestration"],
    ["set tools.codemodeOnly ", "off"],
    ["set steer.mode i", "interrupt"],
    ["reset al", "all"],
    ["panes c", "close"],
    ["unbind a", "all"],
    ["orchestrator ", "neon"],
    ["orchestrator planner c", "claude-opus-5-5"],
    ["compact ", "--undo"],
    ["conversations ", "clean"],
    ["remote-control ", "stop"],
  ])
    assert.ok((await choices(prefix)).includes(want), prefix);
  for (const hidden of ["profile n", "strict-codemode o", "orchestrator planner nonexistent"]) {
    assert.deepEqual(await choices(hidden), []);
  }
  const { ctx, record } = recordingContext("/project");
  await hub.handler("help", ctx);
  assert.match(record.notices.at(-1).message, /\/agy <subcommand>[^]*settings[^]*uninstall/);
});
