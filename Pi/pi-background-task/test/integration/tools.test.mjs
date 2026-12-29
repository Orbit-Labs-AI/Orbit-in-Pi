import assert from "node:assert/strict";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createBashTool } from "@earendil-works/pi-coding-agent";
import { Value } from "typebox/value";
import { plainTheme, recordingPi } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { setEnv } from "../../../../scripts/pi/testkit/files.mjs";
import { registerTools } from "../../src/tools/register.ts";
import { STARTED_ENTRY } from "../../src/transcript/entries.ts";
import { loaded, session } from "../support/session.mjs";
import { TASK_A, TASK_B, taskId } from "../support/tasks.mjs";
import { privateTmux } from "../support/tmux.mjs";

privateTmux();

const NAMES = ["task_start", "task_status", "task_logs", "task_send", "task_wait", "task_kill"];

test("the six tools reach codemode and tool search through one namespace, and take no space in a request", (t) => {
  const { tools } = loaded(t).api;
  assert.deepEqual([...tools.keys()], NAMES);
  for (const { exposure, namespace } of tools.values())
    assert.deepEqual([exposure, namespace.name], ["deferred", "background_tasks"]);
  const hints = NAMES.map((name) => Object.keys(tools.get(name).annotations ?? {}).join());
  assert.deepEqual(hints, ["", "readOnlyHint", "readOnlyHint", "", "readOnlyHint", "destructiveHint"]);
});

test("a choice of words is declared as an enum, the one form every provider accepts", (t) => {
  const { tools } = loaded(t).api;
  const { key } = tools.get("task_send").parameters.properties;
  const keys = ["Ctrl+C", "Ctrl+D", "Ctrl+Z", "Escape", "Up", "Down", "Left", "Right"];
  assert.deepEqual({ ...key }, { type: "string", enum: keys });
  assert.doesNotMatch(JSON.stringify([...tools.values()].map(({ parameters }) => parameters)), /anyOf|const/);
});

test("a task from its start to its end: short text for the model, declared values for a script", async (t) => {
  const app = await session(t, { context: { model: { provider: "anthropic", id: "claude" }, thinkingLevel: "high" } });
  const results = {};
  const call = async (name, params, onUpdate) => {
    const result = await app.call(name, params, onUpdate);
    assert.ok(Value.Check(app.api.tools.get(name).outputSchema, result.structuredContent), name);
    results[name] = result;
    return result.content[0].text;
  };
  const command =
    'echo "$PI_SESSION_ID $PI_PROVIDER/$PI_MODEL $PI_REASONING_LEVEL"; read -r line; echo "got $line"; exit 2';
  const started = await call("task_start", { command, name: "asker" });
  const id = results.task_start.details.taskId;
  assert.equal(started, `Started ${id} (asker); status: running.`);
  assert.deepEqual(app.api.entries, [{ customType: STARTED_ENTRY, data: { taskId: id } }]);
  assert.equal(await call("task_status", {}), `${id}: running (asker)`);
  assert.equal(await call("task_send", { taskId: id, text: "hi", enter: true }), `Input sent to ${id}`);
  const updates = [];
  assert.equal(await call("task_wait", { taskIds: [id] }, (update) => updates.push(update)), `${id}: failed, exit 2`);
  assert.equal(updates[0].content[0].text, "Waiting for 1 task(s)…");
  assert.deepEqual(updates[0].details, { waiting: [id] });
  const log = await call("task_logs", { taskId: id });
  assert.match(
    log,
    /^session-1 anthropic\/claude high$/m,
    "the command knows its session as one of Pi's bash tool does",
  );
  assert.match(log, /^got hi\n\n\n\[offset 0 → \d+; endOfLog=true\]$/m);
  assert.equal(await call("task_kill", { taskId: id }), `${id} is failed.`);
  const { durationMs, ...value } = results.task_wait.structuredContent.completed[0];
  assert.deepEqual(value, { taskId: id, name: "asker", status: "failed", exitCode: 2 });
  assert.ok(durationMs > 0);
  assert.doesNotMatch([started, log].join(), /run_|\.pi|socket/, "nothing internal reaches the model");
});

test("a call that the user stops ends within about a second, also when tmux never answers", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const answer = Promise.withResolvers();
  const { pi, tools } = recordingPi();
  registerTools(pi, () => answer.promise);
  const call = (signal) => {
    let state = "open";
    const running = tools.get("task_status").execute("call", {}, signal, undefined, {});
    running.then(
      () => (state = "done"),
      (error) => (state = error.message),
    );
    return async (ms) => {
      t.mock.timers.tick(ms);
      await new Promise((resolve) => setImmediate(resolve));
      return state;
    };
  };
  const abort = new AbortController();
  const [stopped, undisturbed] = [call(abort.signal), call(new AbortController().signal)];
  assert.equal(await stopped(60_000), "open", "nobody has stopped it yet");
  abort.abort();
  assert.equal(await stopped(900), "open", "what is under way may still end");
  assert.match(await stopped(200), /stopped/i);
  const list = t.mock.fn(async () => []);
  answer.resolve({ list });
  assert.equal(await undisturbed(0), "done");
  assert.equal(list.mock.callCount(), 1, "the stopped call does not start when the registry finally opens");
});

test("a task has the shell, prefix and variables that Pi's bash tool has now, also on a tmux server from before", async (t) => {
  const settings = {};
  const app = await session(t, { env: { SHELL: "/bin/sh", GONE: "yes" }, getSettings: () => settings });
  const held = await app.call("task_start", { command: "read -r line" });
  const path = process.env.PATH;
  const command = `printf "%s\\n" "$0" "$prefix" "$VIRTUAL_ENV" "$PATH" "$DATABASE_URL" "\${GONE-unset}"
    command -v python3; echo http://localhost/?q=1`;
  for (const name of ["env one", "env two"]) {
    const venv = join(app.project, name);
    const bin = join(venv, "bin");
    mkdirSync(bin, { recursive: true });
    symlinkSync(process.execPath, join(bin, "python3"));
    setEnv(t, { VIRTUAL_ENV: venv, PATH: `${bin}:${path}`, DATABASE_URL: `db://${name}`, GONE: undefined });
    const bash = createBashTool(app.project, {
      shellPath: settings.shellPath,
      commandPrefix: settings.shellCommandPrefix,
    });
    const expected = await bash.execute("direct", { command });
    const {
      details: { taskId },
    } = await app.call("task_start", { command });
    await app.call("task_wait", { taskIds: [taskId], timeoutSeconds: 5 });
    const log = await app.call("task_logs", { taskId });
    assert.equal(log.details.text.trim(), expected.content[0].text.trim());
    settings.shellPath = "/bin/sh";
    settings.shellCommandPrefix = 'prefix="from Pi"';
  }
  await app.call("task_kill", { taskId: held.details.taskId });
  settings.shellPath = "/missing/custom-shell";
  await assert.rejects(app.call("task_start", { command: "true" }), /Custom shell path not found/);
});

test("a task runs where it is told to, also through a link; elsewhere it says why not", async (t) => {
  const app = await session(t);
  mkdirSync(join(app.project, "real"));
  symlinkSync(join(app.project, "real"), join(app.project, "link"));
  symlinkSync(join(app.project, "missing"), join(app.project, "broken"));
  const { details } = await app.call("task_start", { command: "true", cwd: "link" });
  assert.equal(details.cwd, join(app.project, "link"));
  for (const cwd of ["broken", "/definitely/missing"])
    await assert.rejects(app.call("task_start", { command: "true", cwd }), /does not exist or is not a directory/);
  assert.equal((await app.call("task_status", {})).details.tasks.length, 1);
  await assert.rejects(app.call("task_logs", { taskId: "../x" }), /Invalid taskId/);
});

test("results look the same in any session: known details are drawn, unknown ones show their text", async (t) => {
  const { tools } = (await session(t)).api;
  const draw = (name, details, options = {}) => {
    const result = { content: [{ type: "text", text: "as text" }], details };
    const view = tools
      .get(name)
      .renderResult(result, { expanded: false, isPartial: false, ...options }, plainTheme, {});
    return view
      .render(200)
      .map((line) => line.trimEnd())
      .join("\n");
  };
  const task = {
    taskId: TASK_A,
    name: "build",
    status: "failed",
    cwd: "/work",
    durationMs: 65_000,
    exitCode: 3,
    logPath: "/log",
  };
  assert.equal(draw("task_start", task), `× failed ${TASK_A} build`);
  assert.equal(
    draw("task_kill", task, { expanded: true }),
    `× failed ${TASK_A} build\ncwd: /work\nruntime: 1m 5s\nexit: 3\nlog: /log`,
  );
  const tasks = Array.from({ length: 7 }, (_, n) => ({ ...task, taskId: taskId(n) }));
  assert.equal(draw("task_status", { tasks }).split("\n").length, 5);
  assert.equal(draw("task_status", { tasks }, { expanded: true }).split("\n").length, 7);
  assert.equal(
    draw("task_logs", { text: "1\n2\n3\n4\n5", nextOffset: 9, endOfLog: true }),
    "2\n3\n4\n5\nnext offset 9 · end",
  );
  assert.doesNotMatch(
    draw("task_logs", { text: "raw\u001b]52;c;aGk=\u0007", nextOffset: 0 }),
    /52;c/,
    "raw output stays text",
  );
  assert.equal(draw("task_wait", undefined, { isPartial: true }), "● waiting…");
  assert.equal(
    draw("task_wait", { completed: [task], pending: [TASK_B], timedOut: true }),
    "wait timed out · 1 complete · 1 pending",
  );
  for (const name of NAMES) assert.equal(draw(name, { something: "else" }), "as text");
});

test("the line of a call says what it is about, and a command cannot steer the terminal", async (t) => {
  const { tools } = (await session(t)).api;
  const title = (name, args) =>
    tools
      .get(name)
      .renderCall(args, plainTheme, {})
      .render(200)
      .map((line) => line.trimEnd())
      .join("\n");
  assert.equal(title("task_start", { command: "echo \u001b[2Ja\nb" }), "background echo a\nb");
  assert.equal(
    title("task_send", { taskId: TASK_A, text: "y", key: "Ctrl+C", enter: true }),
    `task input ${TASK_A} text "y" + Ctrl+C + Enter`,
  );
  assert.equal(title("task_wait", { taskIds: [TASK_A] }), "task wait all · 1 task(s)");
  assert.equal(title("task_status", {}), "task status current branch");
  assert.equal(title("task_logs", { taskId: TASK_A, source: "screen" }), `task logs ${TASK_A} screen`);
  assert.equal(title("task_kill", { taskId: TASK_A, force: true }), `force stop ${TASK_A}`);
});

test("partially written or newer task details fall back to plain text without a rendering error", async (t) => {
  const app = await session(t);
  const tool = app.api.tools.get("task_start");
  for (const details of [
    { taskId: TASK_A, status: "later" },
    { taskId: TASK_A, status: "completed", name: "build" },
  ]) {
    const result = tool.renderResult(
      { content: [{ type: "text", text: "raw\u202echange" }], details },
      { expanded: true },
      plainTheme,
      {},
    );
    assert.equal(result.render(100)[0].trim(), "rawchange");
  }
});

test("a task identifier or name in a call or saved result cannot steer the terminal", async (t) => {
  const {
    api: { tools },
  } = await session(t);
  const bad = "bad\u202ename";
  for (const [name, args] of [
    ["task_send", { taskId: bad, text: bad }],
    ["task_status", { taskIds: [bad] }],
    ["task_logs", { taskId: bad }],
    ["task_kill", { taskId: bad }],
  ]) {
    assert.doesNotMatch(tools.get(name).renderCall(args, plainTheme, {}).render(240).join(""), /\u202e/, name);
  }
  const task = {
    taskId: TASK_A,
    name: bad,
    status: "completed",
    cwd: "/",
    logPath: "/log",
    durationMs: 1,
    exitCode: 0,
  };
  for (const [name, details] of [
    ["task_start", task],
    ["task_status", { tasks: [task] }],
  ]) {
    const render = tools.get(name).renderResult({ details, content: [] }, { expanded: true }, plainTheme, {});
    assert.doesNotMatch(render.render(200).join(""), /\u202e/, name);
  }
});

test("a malformed saved notice cannot break a resumed transcript", async (t) => {
  const { api } = await session(t);
  const notice = api.renderers.get("pi-background-task:completion");
  assert.doesNotThrow(() => notice({ details: { tasks: [{ status: "unexpected" }, null] } }, {}, plainTheme));
  const entry = api.renderers.get("pi-background-task:output")(
    { data: { title: "name\u202eX", body: "bad\u202eY" } },
    {},
    plainTheme,
  );
  assert.doesNotMatch(entry.render(200).join(""), /\u202e/);
});

test("a tool call may be drawn before all its arguments have arrived", async (t) => {
  const {
    api: { tools },
  } = await session(t);
  for (const tool of tools.values()) {
    const row = tool.renderCall({}, plainTheme, { argsComplete: false });
    assert.doesNotMatch(row.render(120).join(""), /undefined/);
  }
});
