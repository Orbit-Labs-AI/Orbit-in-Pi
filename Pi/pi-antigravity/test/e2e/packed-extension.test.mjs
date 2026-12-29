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
import { Terminal } from "../../../../scripts/pi/testkit/terminal.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { says } from "../support/agy.mjs";
import { ON_AGY, packed } from "../support/packed.mjs";

const path = (name) => fileURLToPath(new URL(name, import.meta.url));
const args = [...ON_AGY, "--no-session"];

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

test("a long account name can be read to the end before deciding to remove it", async (t) => {
  const { pi } = await packed(t);
  const terminal = pi.terminal(t, { args });
  await terminal.see("gemini-4-neon");
  const label = "A shared account for ".repeat(9) + "Project Mercury";
  terminal.send("/agy accounts rename antigravity-1 " + label);
  await terminal.see("Renamed antigravity-1 label");
  terminal.resize(32, 10);
  terminal.send("/agy accounts remove antigravity-1");
  await terminal.see(/Esc No +Enter read on/, "a question, with no approval yet", 4000);
  terminal.key("End");
  await terminal.see(/Mercury[^]*Enter Yes/, "the whole account name and the choice");
  terminal.clickOn("Esc No");
  await terminal.see((text) => !text.includes("Enter Yes"), "the question closes");
  const settings = readJson(join(pi.agentDir, "pi-antigravity/config.json"));
  assert.equal(settings.accounts.list[0].label, label);
  await terminal.exit();
});

test("a narrow permission keeps a visible refusal and exposes the entire command before approval", async (t) => {
  const line = `echo ${"验证内容".repeat(65)} ; echo END-OF-COMMAND`;
  const permission = {
    toolCall: {
      toolCallId: "run",
      name: "run_command",
      title: "记录变更".repeat(35),
      kind: "execute",
      rawInput: { CommandLine: line },
    },
    options: [
      { kind: "allow_once", name: "Allow once", optionId: "yes" },
      { kind: "reject_once", name: "Reject", optionId: "no" },
    ],
  };
  const request = {
    id: "question",
    method: "elicitation/create",
    params: {
      mode: "form",
      message: "Choose a city",
      requestedSchema: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
    },
  };
  const { pi, agy } = await packed(t, [
    { permissions: [permission], requests: [request], updates: [says("Answered.")] },
  ]);
  const terminal = pi.terminal(t, { args });
  /** A dialog takes no key before the keyboard has paused. */
  const press = (key, seen) =>
    until(() => seen.test(terminal.rows.join("\n")) || void terminal.key(key), `${seen} after ${key}`, {
      everyMs: 700,
    });
  await terminal.see("gemini-4-neon");
  terminal.resize(40, 15);
  terminal.send("review command");
  await agy.asked("session/prompt");
  await terminal.see("Reject", "a visible Reject at 40 columns", 4000);
  assert.match(terminal.rows.join("\n"), /Reject/);
  assert.match(terminal.rows.join("\n"), /Allow/);
  assert.match(terminal.rows.join("\n"), /read on/i);
  terminal.key("1");
  await press("Enter", /验证内容/);
  assert.equal(agy.requests("response").length, 0);
  terminal.key("End");
  await terminal.see("END-OF-COMMAND", "the end of the command", 3000);
  terminal.key("Escape");
  await agy.asked("response");
  assert.equal(agy.requests("response")[0].result.outcome.optionId, "no");
  terminal.resize(32, 10);
  await terminal.see("Choose a city", "the form at 32 columns", 3000);
  await press("Enter", /city · string/);
  terminal.send("东京");
  await terminal.see("Review", "answers ready for review", 3000);
  terminal.key("r");
  await terminal.see("Review answers", "the review", 3000);
  terminal.key("End");
  await terminal.see("东京", "the full answer", 3000);
  terminal.key("s");
  await agy.asked("response", 2);
  assert.deepEqual(agy.requests("response")[1].result, { action: "accept", content: { city: "东京" } });
  assert.equal(agy.prompts.length, 1);
  await terminal.exit();
});

test("the board takes AGY's setup answers in Rex, then opens read-only, is reused and closes with Pi", async (t) => {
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
    join(pi.bin, "tmux"),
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
  await terminal.see(/questions in the pane once per account, then opens the Swarm board/, "how to finish setup", 5000);
  await until(() => readLines(log).filter(([verb]) => verb === "switch-client").length === 2, "a read-only board");
  assert.deepEqual(
    readLines(log)
      .filter(([verb]) => ["switch-client", "send-keys"].includes(verb))
      .map((row) => row.at(-1)),
    ["-r", "/swarm board", "Enter", "-r"],
  );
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

test("a skill of the user's is completed and run as the first thing in a session, behind another extension's message", async (t) => {
  const skill = { name: "probe-skill", description: "Checks what a probe found." };
  const { pi, agy } = await packed(t, [{ updates: [says("The probe is fine.")] }], {
    extensions: [path("../support/hidden-note.ts")],
    scenario: { commands: { orchestration: ["goal", skill] } },
  });
  const terminal = pi.terminal(t, { args });
  await terminal.see("gemini-4-neon");
  terminal.type("/agy run pr");
  await terminal.see(skill.description);
  terminal.key("Tab");
  await terminal.see(/\/agy run probe-skill/);
  terminal.send(" of today");
  await terminal.see("The probe is fine.");
  const [{ prompt }] = agy.requests("session/prompt");
  assert.deepEqual(prompt.at(-1), { type: "text", text: "/probe-skill of today" });
  assert.match(prompt[0].resource.text, /You run in pane 7\./);
  terminal.send("/agy commands");
  await terminal.see("Commands for /agy run");
  terminal.type("goal");
  await terminal.see(/1\/1/);
  terminal.key("Enter");
  await terminal.see(/\/agy run goal/);
  terminal.send("rest");
  await agy.asked("session/prompt", 2);
  assert.equal(agy.prompts[1], "/goal rest");
  await terminal.exit();
  await agy.ended();
});
