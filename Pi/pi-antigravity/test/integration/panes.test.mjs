import assert from "node:assert/strict";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setEnv, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { FakeRex } from "../../../../scripts/pi/testkit/rex.mjs";
import { Terminal } from "../../../../scripts/pi/testkit/terminal.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { Account } from "../../src/accounts/account.ts";
import { IDENTITY } from "../../src/identity.ts";
import { registry } from "../../src/kit/rex/registry.ts";
import { SavedPanes } from "../../src/kit/rex/saved.ts";
import { AgyPanes } from "../../src/panes/panes.ts";
import { showView, VIEWS } from "../../src/panes/views.ts";

const PROMPT = "? for shortcuts";
const TIMING = { pollMs: 1, readyMs: 200, setupMs: 20, setupPollMs: 1, enterMs: 1, settleMs: 1 };
const CONVERSATION = { id: "agy-1", accountId: "antigravity-1" };

/** A tmux that keeps its sessions; the views in them show what they were asked for at once. */
class FakeTmux {
  sessions = new Map();
  calls = [];

  exec = (args) => {
    this.calls.push(args);
    const [verb, ...rest] = args;
    const name = rest[rest.indexOf(verb === "new-session" ? "-s" : "-t") + 1]?.replace(/^=|:$/g, "");
    if (verb === "new-session") this.sessions.set(name, { command: rest.slice(rest.indexOf("-c") + 2), shown: PROMPT });
    const session = this.sessions.get(name);
    if (!session) return { code: 1, stderr: "can't find session" };
    if (verb === "list-clients") return { stdout: `/dev/test ${session.writable ? 0 : 1}` };
    if (verb === "switch-client") session.writable = !session.writable;
    if (verb === "kill-session") this.sessions.delete(name);
    if (verb === "send-keys" && rest.includes("Enter")) session.shown = "swarm board · esc to close";
    return { stdout: session.shown };
  };
}

/** The panes of a Pi inside Rex. */
function setUp(t, { size, tmux = new FakeTmux(), others = {}, env = {}, now = {} } = {}) {
  const home = tempDir(t);
  setEnv(t, {
    REX_BLOCK: FakeRex.PI,
    REX_BIN: undefined,
    HOME: home,
    AGY_GEMINI_DIR: undefined,
    AGY_APP_DATA_DIR: undefined,
    ...env,
  });
  registry().blocks.clear();
  t.after(() => registry().blocks.clear());
  const rex = new FakeRex(size ? { size } : {});
  const account = new Account({ id: "antigravity-1", label: "One" }, 0, home);
  const makePanes = () =>
    new AgyPanes({
      cli: { absoluteBinary: "/bin/agy" },
      accounts: { active: () => account },
      exec: rex.exec({ ...(tmux ? { tmux: tmux.exec } : {}), ...others }),
      timing: TIMING,
    });
  const panes = makePanes();
  t.after(() => panes.closeAll());
  const ctx = { cwd: home, mode: "tui", ...now };
  const board = (conversation = CONVERSATION, focus) => panes.view(VIEWS.board, conversation, ctx, focus);
  const programs = () => Object.values(rex.state.programs).map(({ command }) => command.join(" "));
  return { rex, panes, ctx, board, tmux, programs, account, home, makePanes };
}

for (const [where, options] of [
  ["outside of Rex", { env: { REX_BLOCK: undefined } }],
  ["with the pane of another terminal in the variables", { env: { REX_BLOCK: "block:gone" } }],
  ["without a terminal interface", { now: { mode: "print" } }],
])
  test(`no pane opens ${where}`, async (t) => {
    const { rex, board, panes, ctx } = setUp(t, { ...options, others: { git: () => ({ stdout: " a.ts | 2 +-\n" }) } });
    assert.equal(await board(), false);
    assert.equal(await panes.diff(CONVERSATION, ctx), "a.ts | 2 +-");
    assert.equal(rex.picture, "pi");
  });

test("the board opens beside Pi without taking the focus, to look at only, and ends with its last pane", async (t) => {
  const bin = tempDir(t);
  writeFiles(bin, { tmux: "" });
  chmodSync(join(bin, "tmux"), 0o755);
  // Rex starts the pane with neither of them.
  const { rex, board, tmux, account } = setUp(t, { env: { PATH: bin, TMUX_TMPDIR: "/my/sockets" } });
  assert.equal(await board(CONVERSATION, false), true);
  assert.equal(rex.picture, "pi | agy: swarm");
  assert.equal(rex.state.focused, FakeRex.PI);
  const [[name, session]] = tmux.sessions;
  assert.equal(name, "pi-agy-swarm-board-agy-1");
  assert.match(
    session.command.join(" "),
    new RegExp(`^env -u AGY_GEMINI_DIR .*HOME=${account.home} .*/bin/agy --conversation agy-1$`),
  );
  const [{ command, env }] = Object.values(rex.state.programs);
  assert.equal(
    command.join(" "),
    `${join(bin, "tmux")} attach-session -r -t =${name} ; set-option destroy-unattached on`,
  );
  assert.equal(env.TMUX_TMPDIR, "/my/sockets");
  await until(() => session.shown.includes("swarm board"), "the view");
  const typed = tmux.calls.filter(([verb]) => verb === "send-keys").map((args) => args.slice(3).join(" "));
  assert.deepEqual(typed, ["-l /swarm board", "Enter"]);
});

async function restartedBoard(t) {
  const { rex, board, panes, ctx, home, makePanes, tmux } = setUp(t, {
    now: { sessionManager: { getSessionId: () => "mine" } },
  });
  setEnv(t, { PI_CODING_AGENT_DIR: home });
  const saved = SavedPanes.for(IDENTITY, ctx);
  await panes.restore(ctx, saved);
  await board(CONVERSATION, false);
  const [old] = rex.panes;
  const terminal = Terminal.start(t, { command: ["/bin/sh"], cwd: home, env: process.env });
  const pid = Number(terminal.tmux("display-message", "-p", "#{pane_pid}"));
  delete globalThis[Symbol.for("orbit.rex.side-strip.v1")];
  tmux.sessions.clear();
  rex.restart({ [old]: { foreground: { name: "sh", pid }, ancestors: [] } });
  const returned = makePanes();
  t.after(() => returned.closeAll());
  return { rex, ctx, saved, returned, old, tmux };
}

test("a board resumes in its old place for the same account and a simultaneous command takes that board", async (t) => {
  const { rex, ctx, saved, returned, old } = await restartedBoard(t);
  await Promise.all([returned.restore(ctx, saved), returned.view(VIEWS.board, CONVERSATION, ctx, false)]);
  assert.equal(rex.panes.length, 1);
  assert.notEqual(rex.panes[0], old);
  assert.equal(rex.state.focused, FakeRex.PI);
  assert.ok(returned.shows("swarm-board", CONVERSATION.id));
  await returned.closeAll();
  assert.equal(saved.pending, false);
});

test("a board asked for while its return fails opens all the same", async (t) => {
  const { rex, ctx, saved, returned } = await restartedBoard(t);
  const answer = rex.answer.bind(rex);
  let splits = 0;
  rex.answer = (args) => {
    if (args.includes("session.new_split") && !splits++) throw new Error("no room");
    return answer(args);
  };
  const restoring = returned.restore(ctx, saved);
  const [, shown] = await Promise.all([
    assert.rejects(restoring, /no room/),
    returned.view(VIEWS.board, CONVERSATION, ctx, false),
  ]);
  assert.deepEqual([shown, rex.picture], [true, "pi | agy: swarm"]);
});

test("a missing account leaves no empty board and never opens the conversation on the default account", async (t) => {
  const { rex, ctx, saved, returned, old, tmux } = await restartedBoard(t);
  saved.mark({ key: VIEWS.board.key, target: "agy-1::antigravity-missing" }).save(old);
  await returned.restore(ctx, saved);
  assert.equal(rex.picture, "pi");
  assert.equal(tmux.sessions.size, 0);
  assert.equal(saved.pending, false);
});

test("asked for again a pane comes up, for another conversation it is replaced, and one the user closed opens anew", async (t) => {
  const { rex, board, panes } = setUp(t);
  await board(CONVERSATION, false);
  const [first] = rex.panes;
  await board();
  assert.deepEqual([rex.panes, rex.state.focused], [[first], first]);
  await board({ id: "agy-2" });
  assert.equal(rex.panes.length, 1);
  assert.notEqual(rex.panes[0], first);
  assert.equal(panes.shows("swarm-board", "agy-2"), true);
  rex.drop(rex.panes[0]);
  await board({ id: "agy-2" });
  assert.equal(rex.picture, "pi | agy: swarm");
});

test("the panes of all Orbit packages share one strip, stacked beside Pi, or side by side below it on a narrow screen", async (t) => {
  const wide = setUp(t);
  registry().blocks.add(
    await wide.rex.answer([
      "api",
      "call",
      "-s",
      FakeRex.PI,
      "session.new_split",
      JSON.stringify({
        anchor_id: FakeRex.PI,
        direction: "horizontal",
        side: "after",
        ratio: 0.6,
        layout: { block: { label: "metrics", options: {} } },
      }),
    ]).block_ids[0],
  );
  await wide.board();
  await wide.panes.view(VIEWS.tasks, CONVERSATION, wide.ctx);
  assert.equal(wide.rex.picture, "pi | ((metrics / agy: swarm) / agy: tasks)");
  assert.deepEqual(wide.rex.shares, { pi: 0.6, metrics: 0.13, "agy: swarm": 0.13, "agy: tasks": 0.13 });
  await wide.panes.closeAll();
  assert.equal(wide.rex.picture, "pi | metrics", "another package's pane is not ours to close");
  const narrow = setUp(t, { size: { columns: 90, rows: 50 } });
  await narrow.board();
  await narrow.panes.view(VIEWS.agents, CONVERSATION, narrow.ctx);
  assert.equal(narrow.rex.picture, "pi / (agy: swarm | agy: agents)");
});

test("leaving a session closes the panes of its conversation, and a file the user reads stays", async (t) => {
  const { rex, board, panes, ctx, home } = setUp(t);
  writeFiles(home, { "plan.md": "# Plan" });
  await board();
  await panes.view(VIEWS.diff, CONVERSATION, ctx);
  await panes.file("plan.md", ctx);
  await panes.closeConversation();
  assert.equal(rex.picture, "pi | agy: plan.md");
  assert.deepEqual(Object.keys(panes.status.open), ["agy-artifact"]);
  await panes.closeAll();
  assert.equal(rex.picture, "pi");
});

test("a pane that was still opening when the session was left does not come up after that", async (t) => {
  const { rex, board, panes } = setUp(t);
  const opening = board();
  await panes.closeConversation();
  await opening;
  assert.deepEqual([rex.picture, panes.status.open], ["pi", {}]);
  await board();
  assert.equal(rex.picture, "pi | agy: swarm", "the next one opens");
});

test("nothing opens over a pane that Rex cannot close: it stays known, and is closed the next time", async (t) => {
  const { rex, board, panes } = setUp(t);
  await board();
  const answer = rex.answer.bind(rex);
  rex.answer = (args) => {
    if (args[1] === "close") throw new Error("Rex is busy");
    return answer(args);
  };
  await assert.rejects(board({ id: "agy-2" }), /could not close the pane "agy: swarm"/);
  assert.deepEqual([rex.picture, panes.shows("swarm-board", "agy-1")], ["pi | agy: swarm", true]);
  rex.answer = answer;
  await panes.closeAll();
  assert.equal(rex.picture, "pi");
});

test("a pane that could not be closed is not forgotten: the next time it is closed", async (t) => {
  const { rex, board, panes } = setUp(t);
  await board();
  const answer = rex.answer.bind(rex);
  rex.answer = (args) => {
    if (args[1] === "close") throw new Error("Rex is busy");
    return answer(args);
  };
  assert.equal(await panes.close("swarm-board"), false);
  assert.ok(panes.status.open["swarm-board"]);
  rex.answer = answer;
  assert.equal(await panes.close("swarm-board"), true);
  assert.equal(rex.picture, "pi");
});

test("a view another Pi shows already is looked at too, not started twice", async (t) => {
  const { board, tmux, programs } = setUp(t);
  tmux.sessions.set("pi-agy-swarm-board-agy-1", { shown: "swarm board" });
  await board();
  assert.equal(
    tmux.calls.some(([verb]) => verb === "new-session"),
    false,
  );
  assert.match(programs()[0], /attach-session/);
});

test("an agy whose pane could not be opened does not run on unseen", async (t) => {
  const { rex, board, tmux } = setUp(t);
  const answer = rex.answer.bind(rex);
  rex.answer = (args) => {
    if (args.includes("session.new_split")) throw new Error("no room");
    return answer(args);
  };
  await assert.rejects(board(), /no room/);
  assert.equal(tmux.sessions.size, 0);
});

test("without tmux the pane runs agy itself, and its view is opened there", async (t) => {
  const { rex, board, programs } = setUp(t, { tmux: null });
  const typed = [];
  const answer = rex.answer.bind(rex);
  rex.answer = (args) => {
    if (args[0] === "capture") return typed.length > 1 ? "swarm board" : PROMPT;
    if (args[0] === "send" || args[0] === "send-key") {
      typed.push(args.at(-1));
      return {};
    }
    return answer(args);
  };
  await board();
  assert.match(programs()[0], /^env .*\/bin\/agy --conversation agy-1$/);
  await until(() => typed.length === 2, "the command");
  assert.deepEqual(typed, ["/swarm board", "enter"]);
});

/** A screen that shows one thing after another, and what was typed into it. */
function screen(...shown) {
  const typed = [];
  return {
    typed,
    read: async () => (shown.length > 1 ? shown.shift() : shown[0]),
    type: async (text) => void typed.push(text),
    enter: async () => void typed.push("⏎"),
  };
}

test("a view is asked for only at agy's own prompt, never in a question about trust or a sign-in", async () => {
  const slow = screen(
    "",
    "Signing in…",
    "Do you trust the contents of this folder? ? for shortcuts",
    PROMPT,
    "esc to close",
  );
  await showView(slow, VIEWS.board, TIMING);
  assert.deepEqual(slow.typed, ["/swarm board", "⏎"]);
  const stuck = screen("Do you trust the contents of this folder?");
  await showView(stuck, VIEWS.board, { ...TIMING, readyMs: 20 });
  assert.deepEqual(stuck.typed, []);
  const late = screen(PROMPT, "Do you trust the contents of this folder? ? for shortcuts");
  await showView(late, VIEWS.board, TIMING);
  assert.deepEqual(late.typed, ["/swarm board"], "never press Enter on a late question");
});

test("all views wait past startup for AGY's questions, checking only occasionally and stopping with the pane", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 });
  const first = "Welcome to Antigravity CLI!\nChoose your color scheme:";
  const trust = "Do you trust the contents of this folder? ? for shortcuts";
  const views = Object.values(VIEWS);
  const waiting = views.map(() => ({ ...screen(), looks: 0 }));
  const ready = () => Date.now() >= 60_000;
  for (const [i, pane] of waiting.entries()) {
    pane.read = async () => {
      pane.looks++;
      if (!ready()) return i % 2 ? trust : first;
      return pane.typed.includes("⏎") ? "esc to close" : PROMPT;
    };
  }
  const notices = [];
  const opened = waiting.map((pane, i) => showView(pane, views[i], undefined, (message) => notices.push(message)));
  const tick = async () => {
    await new Promise(setImmediate);
    t.mock.timers.tick(250);
  };
  for (let i = 0; i < 240; i++) await tick();
  for (const pane of waiting) {
    assert.deepEqual(pane.typed, []);
    assert.ok(pane.looks < 45, "not four times a second while the user reads");
  }
  for (let i = 0; i < 20; i++) await tick();
  await Promise.all(opened);
  assert.equal(notices.length, views.length, "one notice per opening, not per look");
  assert.deepEqual(
    waiting.map(({ typed }) => typed),
    views.map(({ command }) => [command, "⏎"]),
  );

  const gone = screen(first, undefined, PROMPT);
  const closed = showView(gone, VIEWS.board);
  for (let i = 0; i < 20; i++) await tick();
  await closed;
  assert.deepEqual(gone.typed, []);
});

test("a command agy has dropped is given once more, and only its Enter when it still stands there", async () => {
  const dropped = screen(PROMPT, PROMPT, PROMPT, "swarm board");
  await showView(dropped, VIEWS.board, TIMING);
  assert.deepEqual(dropped.typed, ["/swarm board", "⏎", "/swarm board", "⏎"]);
  const standing = screen(PROMPT, PROMPT, `> /swarm board  ${PROMPT}`, "message board");
  await showView(standing, VIEWS.board, TIMING);
  assert.deepEqual(standing.typed, ["/swarm board", "⏎", "⏎"]);
  const never = screen(PROMPT);
  await showView(never, VIEWS.tasks, TIMING);
  assert.equal(never.typed.length <= 4, true, "and then left alone");
});

test("a text AGY wrote opens in a pager, in color where bat is; a picture or a page in the program for it", async (t) => {
  const opened = [];
  const { rex, panes, ctx, home, programs } = setUp(t);
  const answer = rex.answer.bind(rex);
  rex.answer = (args) => (args[0] === "open" ? (opened.push(args[1]), {}) : answer(args));
  writeFiles(home, {
    "a 'b'.ts": "text",
    "shot.png": Buffer.from([0x89, 0, 1]),
    "page.html": "<p>",
    "bin/less": "",
    "bin/bat": "",
  });
  for (const name of ["less", "bat"]) chmodSync(join(home, "bin", name), 0o755);
  setEnv(t, { PATH: join(home, "bin") });
  assert.equal(await panes.file("a 'b'.ts", ctx), undefined);
  assert.equal(programs()[0], `${home}/bin/bat --paging=always --pager ${home}/bin/less -R -- ${home}/a 'b'.ts`);
  for (const name of ["shot.png", "page.html"]) assert.equal(await panes.file(name, ctx), `Opened artifact: ${name}`);
  assert.deepEqual(opened, [join(home, "shot.png"), join(home, "page.html")]);
  setEnv(t, { PATH: "/nonexistent" });
  await panes.close("agy-artifact");
  await panes.file("a 'b'.ts", ctx);
  assert.match(
    programs().at(-1),
    /^\/bin\/sh -c cat -- '.*a '\\''b'\\''\.ts'; .*read _$/,
    "a plain cat would end at once, and the pane with it",
  );
  await assert.rejects(panes.file("missing.md", ctx), /Artifact not found/);
});

/** One of AGY's page programs, which serves nothing but says on which port it would. */
const PAGE = `import { createServer } from "node:http";
const { ANTIGRAVITY_SIDECAR_UI_TOKEN: token, ANTIGRAVITY_SIDECAR_APP_DATA_DIR: data } = process.env;
if (process.env.PAGE_FAILS) { console.error("no display"); process.exit(3); }
createServer((request, response) => response.end(JSON.stringify({ token, data, pid: process.pid })))
  .listen(0, "127.0.0.1", function () { console.log("listening on 127.0.0.1:" + this.address().port); });`;

function withPages(t, options = {}) {
  const opened = [];
  const set = setUp(t, {
    ...options,
    env: { REX_BLOCK: undefined, ANTIGRAVITY_SIDECAR_UI_TOKEN: "agy's own", ...options.env },
  });
  const opener = process.platform === "darwin" ? "open" : "xdg-open";
  const exec = async (command, args) => (
    opened.push([command, ...args]),
    { code: 0, stdout: "", stderr: "", killed: false }
  );
  const panes = new AgyPanes({ cli: { absoluteBinary: "agy" }, accounts: { active: () => set.account }, exec });
  t.after(() => panes.closeAll());
  writeFiles(set.home, {
    ".gemini/config/node_modules/sidecar_sdk/register_loader.js": "",
    ".gemini/antigravity-cli/builtin/plugins/swarm/sidecars/swarm_board/main.mjs": PAGE,
  });
  return { ...set, panes, opened, opener };
}

test("AGY's page opens in the browser with a token of its own, serves the next conversation too, and goes with the session", async (t) => {
  const { panes, ctx, opened, opener, account } = withPages(t);
  const said = await panes.page("swarm-web", CONVERSATION, ctx);
  const [, address] = /^Swarm web UI: (http:\S+)$/.exec(said);
  assert.deepEqual(opened, [[opener, address]]);
  const url = new URL(address);
  const served = await (await fetch(url)).json();
  assert.equal(url.searchParams.get("conversationId"), "agy-1");
  assert.equal(url.searchParams.get("token"), served.token);
  assert.notEqual(served.token, "agy's own", "with AGY's own, whoever finds the port could write into conversations");
  assert.equal(served.data, account.appDataDir);
  const again = new URL((await panes.page("swarm-web", { id: "agy-2" }, ctx)).split(": ")[1]);
  assert.deepEqual([again.port, again.searchParams.get("conversationId")], [url.port, "agy-2"]);
  assert.match(panes.status.pages[0], /swarm-web \(pid=\d+, port=\d+\)/);
  await panes.closeConversation();
  await until(
    () =>
      fetch(url).then(
        () => false,
        () => true,
      ),
    "the end of the page",
  );
  assert.deepEqual(panes.status.pages, []);
});

test("a page that was still starting when everything was closed opens in no browser, and its program ends", async (t) => {
  const { panes, ctx, opened } = withPages(t);
  const early = panes.page("swarm-web", CONVERSATION, ctx);
  await panes.closeAll();
  assert.equal(await early, undefined);
  const late = panes.page("swarm-web", CONVERSATION, ctx);
  await until(() => panes.status.pages.length, "its program");
  await panes.closeAll();
  assert.equal(await late, undefined);
  assert.deepEqual([opened, panes.status.pages], [[], []]);
});

test("a page that does not start says why, and one AGY does not have names the file", async (t) => {
  const { panes, ctx } = withPages(t, { env: { PAGE_FAILS: "1" } });
  await assert.rejects(panes.page("swarm-web", CONVERSATION, ctx), /Swarm web UI failed: no display/);
  await assert.rejects(
    panes.page("metrics", CONVERSATION, ctx),
    /AGY metrics UI failed: AGY has no .*metrics_pane\/main\.mjs/,
  );
});
