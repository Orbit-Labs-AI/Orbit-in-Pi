import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import test from "node:test";
import { cleanUp } from "../../../../scripts/pi/testkit/cleanup.mjs";
import { setEnv, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { FakeRex } from "../../../../scripts/pi/testkit/rex.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { Account } from "../../src/accounts/account.ts";
import { isRunning } from "../../src/kit/programs.ts";
import { AgyPanes } from "../../src/panes/panes.ts";
import { VIEWS } from "../../src/panes/views.ts";

function terminal(t, exec) {
  const home = tempDir(t);
  setEnv(t, { HOME: home, REX_BLOCK: FakeRex.PI, REX_BIN: undefined, AGY_GEMINI_DIR: undefined });
  const account = (id = "antigravity-1") => new Account({ id, label: id }, 0, home);
  const panes = new AgyPanes({
    cli: { absoluteBinary: "/bin/agy" },
    accounts: { active: account },
    exec,
    timing: { pollMs: 1, readyMs: 200, enterMs: 1, settleMs: 1 },
  });
  cleanUp(t, () => panes.closeAll());
  return { home, panes, account, ctx: { mode: "tui", cwd: home } };
}

test("RPC and JSON runs never contact Rex through an inherited block", async (t) => {
  const rex = new FakeRex();
  const { panes, ctx } = terminal(t, rex.exec());
  for (const mode of ["rpc", "json"])
    assert.equal(await panes.view(VIEWS.board, { id: "one" }, { ...ctx, mode }), false);
  assert.deepEqual(rex.calls, []);
});

test("a malformed split or one naming Pi itself never receives the view command or gets closed", async (t) => {
  const rex = new FakeRex();
  const { panes, ctx } = terminal(t, rex.exec());
  const answer = rex.answer.bind(rex);
  for (const block of [undefined, "", "block:", "other", FakeRex.PI]) {
    rex.answer = (args) => (args[4] === "session.new_split" ? { block_ids: [block] } : answer(args));
    await assert.rejects(panes.view(VIEWS.diff, { id: "one" }, ctx), /opened no pane/);
  }
  await panes.closeAll();
  assert.ok(!rex.calls.some(([group, verb]) => group.startsWith("send") || verb === "close"));
});

test("without rex on PATH or tmux, the tasks view opens directly through the macOS Rex bundle", async (t) => {
  const original = fs.existsSync;
  const stub = t.mock.method(fs, "existsSync", (path) =>
    String(path).endsWith(".app/Contents/MacOS/rex")
      ? String(path).endsWith("Rex Server.app/Contents/MacOS/rex")
      : original(path),
  );
  syncBuiltinESMExports();
  cleanUp(t, () => {
    stub.mock.restore();
    syncBuiltinESMExports();
  });
  const rex = new FakeRex();
  const typed = [];
  const run = rex.exec();
  const { panes, ctx } = terminal(t, async (program, args) => {
    if (!program.endsWith("Rex Server.app/Contents/MacOS/rex")) return { code: 127, stdout: "", stderr: "not found" };
    const [, verb] = args;
    if (verb === "capture") return { code: 0, stdout: typed.length === 2 ? "Tasks" : "? for shortcuts" };
    if (verb.startsWith("send")) {
      typed.push(args.at(-1));
      return { code: 0, stdout: "" };
    }
    return run("rex", args);
  });
  assert.ok(await panes.view(VIEWS.tasks, { id: "one" }, ctx));
  await until(() => typed.length === 2, "the tasks view");
  assert.deepEqual(typed, ["/tasks", "enter"]);
  assert.equal(rex.picture, "pi | agy: tasks");
});

test("simultaneous metrics views share one program per account and release the previous account's program", async (t) => {
  const rex = new FakeRex();
  const opened = [];
  const { home, panes, account, ctx } = terminal(
    t,
    rex.exec({
      rex: (args) => {
        if (args[0] === "open") return void opened.push(new URL(args[1]));
        return { stdout: JSON.stringify(rex.answer(args)) };
      },
    }),
  );
  setEnv(t, { ANTIGRAVITY_CONVERSATION_ID: "other" });
  writeFiles(home, {
    ".gemini/config/node_modules/sidecar_sdk/register_loader.js": "",
    ".gemini/config/plugins/metrics/sidecars/metrics_pane/main.mjs": `
      import { createServer } from "node:http";
      const { ANTIGRAVITY_EXECUTABLE_DATA_DIR: data, ANTIGRAVITY_CONVERSATION_ID: pinned } = process.env;
      createServer((_, reply) => reply.end(JSON.stringify({ data, pinned, pid: process.pid })))
        .listen(0, "127.0.0.1", function () {
          process.stdout.write("listen");
          setImmediate(() => console.log("ing on 127.0.0.1:" + this.address().port));
        });`,
  });
  const show = (accountId, id) => panes.page("metrics", { accountId, id }, ctx);
  const read = async (url) => (await fetch(url)).json();
  await show("antigravity-1", "first");
  const [first] = opened;
  const previous = await read(first);
  assert.equal(previous.data, account("antigravity-1").appDataDir);
  await Promise.all([show("antigravity-2", "second"), show("antigravity-2", "third")]);
  const [, second, third] = opened;
  assert.equal(second.port, third.port);
  assert.notEqual(first.searchParams.get("token"), second.searchParams.get("token"));
  assert.deepEqual(
    opened.map((url) => url.searchParams.get("conversationId")),
    ["first", "second", "third"],
  );
  const next = await read(second);
  assert.equal(next.data, account("antigravity-2").appDataDir);
  assert.equal(next.pinned, undefined);
  assert.notEqual(next.pid, previous.pid);
  await until(() => !isRunning(previous.pid), "the previous account's server to end");
  await panes.closeConversation();
  await until(() => !isRunning(next.pid), "the last server to end");
});
