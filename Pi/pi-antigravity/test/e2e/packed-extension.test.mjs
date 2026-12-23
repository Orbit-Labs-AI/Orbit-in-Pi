import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { cleanUp } from "../../../../scripts/pi/testkit/cleanup.mjs";
import { readJson, readLines } from "../../../../scripts/pi/testkit/files.mjs";
import { FakeRex } from "../../../../scripts/pi/testkit/rex.mjs";
import { PiSandbox } from "../../../../scripts/pi/testkit/sandbox.mjs";
import { Terminal } from "../../../../scripts/pi/testkit/terminal.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { MockAgy, says } from "../support/agy.mjs";
import { ACCOUNT, SIGNED_IN } from "../support/pi.mjs";

const path = (name) => fileURLToPath(new URL(name, import.meta.url));
const args = ["--provider", ACCOUNT, "--model", "gemini-4-neon", "-e", "builtin:codemode", "--no-session"];

async function packed(t, prompts = []) {
  const agy = new MockAgy(t, { database: true, prompts });
  const pi = await PiSandbox.create(t, {
    tools: [path("../..")],
    settings: { defaultTools: ["+codemode"] },
    env: { AGY_BIN: agy.binary },
    files: {
      "pi-antigravity/config.json": { accounts: { list: [{ id: ACCOUNT, label: "Test" }] } },
      "auth.json": { [ACCOUNT]: SIGNED_IN },
    },
  });
  return { pi, agy };
}

async function rpc(t, prompts) {
  const { pi, agy } = await packed(t, prompts);
  const child = spawn(process.execPath, pi.arguments({ args: [...args, "--mode", "rpc"] }), {
    cwd: pi.project,
    env: pi.env,
  });
  const exited = once(child, "exit");
  cleanUp(t, async () => {
    child.stdin.end();
    const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
    const [code] = await exited;
    clearTimeout(timer);
    assert.equal(code, 0, errors);
  });
  const events = [];
  let errors = "";
  child.stderr.setEncoding("utf8").on("data", (text) => (errors += text));
  createInterface({ input: child.stdout }).on("line", (line) => events.push(JSON.parse(line)));
  return {
    agy,
    send: (type, message) => child.stdin.write(JSON.stringify({ type, message }) + "\n"),
    wait: (type, includes = "") =>
      until(
        () => events.find((event) => event.type === type && JSON.stringify(event).includes(includes)),
        () => `${type} ${includes}: ${errors}\n${JSON.stringify(events.at(-1))}`,
        { timeoutMs: 15_000 },
      ),
  };
}

const answers = ({ messages }) => messages.filter(({ role }) => role === "assistant");

test("in the packed provider a strict RPC turn runs only codemode, not a direct read", async (t) => {
  const code = "return 42";
  const calls = [
    { name: "codemode", arguments: { code } },
    { name: "read", arguments: { path: "notes.txt" } },
  ];
  const run = await rpc(t, [{ callTools: calls }]);
  run.send("prompt", "use codemode");
  const replies = answers(await run.wait("agent_end"));
  const tools = replies.flatMap(({ content }) => content.filter(({ type }) => type === "toolCall"));
  assert.deepEqual(
    tools.map(({ name, arguments: input }) => ({ name, arguments: input })),
    [calls[0]],
  );
  const text = replies
    .at(-1)
    .content.map((block) => block.text)
    .join("");
  assert.match(text, /TOOL:codemode:Script completed[^]*42/);
  assert.match(text, /TOOL:read:Direct tool "read" is disabled/);
  assert.ok(run.agy.processes[0].params.argv.includes("--include-default-customizations=false"));
  assert.deepEqual(
    run.agy.requests("bridge/tools").map(({ names }) => names),
    [["codemode"], ["codemode"]],
  );
});

test("an RPC steer during streaming continues the same reply in the same AGY conversation", async (t) => {
  const run = await rpc(t, [{ updates: [says("Working. ")], hold: true }, { updates: [says("Changed course.")] }]);
  run.send("prompt", "long task");
  await run.wait("message_update", "Working.");
  run.send("steer", "change course");
  const replies = answers(await run.wait("agent_end"));
  assert.equal(replies.length, 1);
  assert.equal(replies[0].content.map(({ text }) => text).join(""), "Working. Changed course.");
  const prompts = run.agy.requests("session/prompt");
  assert.equal(prompts.length, 2);
  assert.equal(prompts[0].sessionId, prompts[1].sessionId);
  assert.equal(run.agy.prompts[1], "change course");
});

test("a Swarm opens its board read-only in Rex; /agy swarm board reuses it and quitting closes the pane", async (t) => {
  const { pi, agy } = await packed(t, [
    {
      swarm: { reader: { conversation_id: "worker", role: "worker", phase: "RUNNING" } },
      updates: [says("Team started.")],
    },
  ]);
  const program = (script) => `#!/bin/sh\nexec "${process.execPath}" "${path(script)}" "$@"\n`;
  pi.program("rex", program("../../../../scripts/pi/testkit/rex.mjs"));
  pi.program("tmux", program("../support/fake-tmux.mjs"));
  const state = join(pi.root, "rex.json");
  const log = join(pi.root, "tmux.jsonl");
  // The terminal uses real tmux. Only Pi sees the test programs on PATH.
  const terminal = Terminal.start(t, {
    command: ["/usr/bin/env", "PATH=" + pi.env.PATH, process.execPath, ...pi.arguments({ args })],
    cwd: pi.project,
    env: {
      ...pi.env,
      PATH: process.env.PATH,
      REX_BLOCK: FakeRex.PI,
      FAKE_REX_STATE: state,
      FAKE_TMUX_LOG: log,
      FAKE_TMUX_STATE: join(pi.root, "tmux.json"),
    },
  });
  const rex = () => new FakeRex({ state: existsSync(state) ? readJson(state) : undefined });
  await terminal.see("gemini-4-neon");
  terminal.send("/swarm review");
  await terminal.see("Team started.");
  await until(() => rex().panes.length === 1, "the automatic board");
  const [block] = rex().panes;
  const id = agy.requests("session/prompt")[0].sessionId;
  const command = rex().state.programs[block].command;
  assert.deepEqual(command, [
    "tmux",
    "attach-session",
    "-r",
    "-t",
    "=pi-agy-swarm-board-" + id,
    ";",
    "set-option",
    "destroy-unattached",
    "on",
  ]);
  assert.equal(rex().state.focused, FakeRex.PI);
  await until(() => readLines(log).some((row) => row.at(-1) === "Enter"), "the board command");
  terminal.send("/agy swarm board");
  await until(() => rex().state.focused === block, "the same board to receive focus");
  assert.deepEqual(
    readLines(log)
      .filter((row) => row.includes("-l"))
      .map((row) => row.at(-1)),
    ["/swarm board"],
  );
  assert.deepEqual(
    readLines(log)
      .find(([name]) => name === "new-session")
      .slice(-3),
    [agy.binary, "--conversation", id],
  );
  await terminal.exit();
  assert.equal(rex().picture, "pi");
  await agy.ended();
});
