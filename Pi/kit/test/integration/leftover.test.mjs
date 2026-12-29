import assert from "node:assert/strict";
import { existsSync, readdirSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setEnv, tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { FakeRex } from "../../../../scripts/pi/testkit/rex.mjs";
import { Terminal } from "../../../../scripts/pi/testkit/terminal.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { RexClient } from "../../src/rex/client.ts";
import { isLeftOver } from "../../src/rex/leftover.ts";
import { SavedPanes } from "../../src/rex/saved.ts";
import { SideStrip } from "../../src/rex/strip.ts";

const PANE_PROGRAM = "/test/pi-viewer.mjs";

const STRIP = Symbol.for("orbit.rex.side-strip.v1");

/** A pane that Rex brought back; `runs` answers each look at what is in it. */
async function pane(t, runs) {
  delete globalThis[STRIP];
  t.after(() => delete globalThis[STRIP]);
  const fake = new FakeRex();
  const rex = new RexClient({ exec: fake.exec(), block: fake.self });
  const block = await new SideStrip(rex).open({ label: "Viewer", command: ["true"] });
  const { answer } = fake;
  fake.answer = function (args) {
    if (args.at(-1) === "process") this.state.programs[block].process = runs();
    return answer.call(this, args);
  };
  return { fake, rex, block };
}

/** A shell in a terminal of its own, as in a pane. */
function shell(t) {
  const terminal = Terminal.start(t, { command: ["/bin/sh"], env: process.env, cwd: tempDir(t) });
  const [pid, tty] = terminal.tmux("display-message", "-p", "#{pane_pid} #{pane_tty}").trim().split(" ");
  return { foreground: { pid: Number(pid), name: "sh" }, tty };
}

test("a shell nobody has typed into, and our own waiting program, are what a restart left", async (t) => {
  const { foreground, tty } = shell(t);
  const login = [{ pid: 1, name: "login" }];
  let now = { foreground, ancestors: login };
  const { rex, block, fake } = await pane(t, () => now);
  assert.equal(await isLeftOver(rex, block), true);

  const { atimeMs, mtimeMs } = statSync(tty);
  utimesSync(tty, new Date(atimeMs + 61_000), new Date(mtimeMs));
  assert.equal(await isLeftOver(rex, block), false, "somebody typed into it a minute after its start");

  now = { foreground: { pid: 7, name: "node", script: PANE_PROGRAM }, ancestors: [foreground, ...login] };
  assert.equal(await isLeftOver(rex, block, undefined, "again"), false, "not another plugin’s waiting program");
  assert.equal(await isLeftOver(rex, block, PANE_PROGRAM), true);
  fake.drop(block);
  assert.equal(await isLeftOver(rex, block), false, "the user closed it");
});

test("a shell that still sets itself up is waited for, a program of the user's is not taken for one", async (t) => {
  const { foreground } = shell(t);
  let looks = 0;
  const setup = { foreground: { pid: 7, name: "git" }, ancestors: [foreground] };
  const starting = await pane(t, () => (++looks < 3 ? setup : { foreground, ancestors: [] }));
  assert.equal(await isLeftOver(starting.rex, starting.block), true);

  const { now } = performance;
  const busy = await pane(t, () => ({ foreground: { ...foreground, name: "ssh" }, ancestors: [] }));
  t.mock.method(performance, "now", () => now.call(performance) + 1000 * looks++);
  assert.equal(await isLeftOver(busy.rex, busy.block), false, "ssh is not the idle shell");
  looks = 0;
  const other = await pane(t, () => ({ foreground: { name: "node", script: "/other/pi-viewer.mjs" } }));
  assert.equal(
    await isLeftOver(other.rex, other.block, PANE_PROGRAM),
    false,
    "the same file name is not the same program",
  );
});

const POSH = "\n \ue200 me on Tuesday at 5:02 AM         0s \ue601 MEM: 61% (39/64GB)\n \ue285 { \ue5ff home } \ue286 ";
/** What shells in Rex showed before the cursor and from it on. */
const UNTOUCHED = {
  zsh: ["me@mac ~ % ", ""],
  bash: ["bash-3.2$ ", ""],
  "oh-my-posh, over two lines, with a clock": [POSH, ""],
  "oh-my-zsh, which ends in the folder": ["➜  project ", ""],
  "a prompt on a line of its own": ["~/project main\n❯ ", ""],
  "a clock on the right": ["me@mac ~ % ", "                         5:02"],
  "a message before the prompt": ["Update available: 3.2\nme@mac ~ % ", ""],
};
const USED = {
  "a draft": ["me@mac ~ % git st", ""],
  "a draft that ends in a blank": ["me@mac ~ % git commit ", ""],
  "a draft that ends like a prompt": ["me@mac ~ % keep this #", ""],
  "a draft in a prompt over two lines": [POSH + "git st", ""],
  "a draft with the cursor back at its start": ["me@mac ~ % g", "it st"],
  "a draft with the cursor between its words": ["me@mac ~ % git ", "st"],
  "a loop that was begun": ["me@mac ~ % for i in 1 2; do\nfor> ", ""],
  "a search in the history": ["me@mac ~ % ", "\nbck-i-search: ls_"],
  "a command without output": ["me@mac ~ % true\nme@mac ~ % ", ""],
  "a job in the background": ["me@mac ~ % sleep 300 &\n[1] 142\nme@mac ~ % ", ""],
  "another folder": ["➜  ~ cd project\n➜  project ", ""],
  "a command whose prompt was shortened": [" \ue285 cd project\n" + POSH, ""],
  "a command with output": ["~\n❯ ls\nsrc\ntest\ndocs\n~\n❯ ", ""],
};

test("a shell counts as untouched by where its cursor stands, whatever its prompt looks like", async (t) => {
  const { foreground } = shell(t);
  const now = { child: foreground, foreground: { ...foreground, cwd: "/work/project" } };
  const { fake, rex, block } = await pane(t, () => now);
  const program = fake.state.programs[block];
  const taken = async (screens) => {
    const found = [];
    for (const [name, screen] of Object.entries(screens)) {
      program.screen = screen;
      if (await isLeftOver(rex, block)) found.push(name);
    }
    return found;
  };
  assert.deepEqual(await taken(UNTOUCHED), Object.keys(UNTOUCHED));
  assert.deepEqual(await taken(USED), []);
});

test("a pane that became wider or narrower in the first minute is still untouched", async (t) => {
  const { foreground, tty } = shell(t);
  const { rex, block } = await pane(t, () => ({ foreground, ancestors: [] }));
  const { atimeMs, mtimeMs } = statSync(tty);
  // At a new size a shell draws its prompt again and goes back to reading.
  utimesSync(tty, new Date(atimeMs + 20_000), new Date(mtimeMs));
  assert.equal(await isLeftOver(rex, block), true);
});

test("the split that brings a pane back moves the shell in it, however late Pi comes", async (t) => {
  const { foreground, tty } = shell(t);
  const { fake, rex, block } = await pane(t, () => ({ foreground, ancestors: [] }));
  assert.equal(await isLeftOver(rex, block), true);
  delete globalThis[STRIP];
  const open = rex.open.bind(rex);
  rex.open = async (...args) => {
    const next = await open(...args);
    const { atimeMs, mtimeMs } = statSync(tty);
    utimesSync(tty, new Date(atimeMs + 600_000), new Date(mtimeMs));
    fake.state.programs[block].screen = [POSH.repeat(2), ""];
    return next;
  };
  const next = await new SideStrip(rex).replace(block, { label: "new", command: ["true"] });
  assert.deepEqual(fake.panes, [next]);
});

test("what somebody typed while the replacement was on its way keeps the pane, and no new one flashes up", async (t) => {
  const { foreground } = shell(t);
  const { fake, rex, block } = await pane(t, () => ({ foreground, ancestors: [] }));
  assert.equal(await isLeftOver(rex, block), true);
  delete globalThis[STRIP];
  const { next } = fake.state;
  fake.state.programs[block].screen = USED["a command without output"];
  await assert.rejects(new SideStrip(rex).replace(block, { label: "new", command: ["true"] }), /no longer idle/);
  assert.deepEqual([fake.panes, fake.state.next], [[block], next]);
});

for (const [how, { program, screen }] of Object.entries({
  "runs something": { program: { name: "ssh", pid: 7 } },
  // At a width of one cell the shell puts a draft on a line of its own.
  "types a draft": { screen: ["me@mac ~ % \ngit st", ""] },
}))
  test(`a shell in which the user ${how} while its replacement opens keeps its pane`, async (t) => {
    const { foreground } = shell(t);
    let now = { foreground, ancestors: [] };
    const { fake, rex, block } = await pane(t, () => now);
    assert.equal(await isLeftOver(rex, block), true);
    delete globalThis[STRIP];
    const open = rex.open.bind(rex);
    rex.open = async (...args) => {
      const next = await open(...args);
      if (program) now = { foreground: program, ancestors: [foreground] };
      fake.state.programs[block].screen = screen;
      return next;
    };
    await assert.rejects(new SideStrip(rex).replace(block, { label: "new", command: ["true"] }), /no longer idle/);
    assert.deepEqual(fake.panes, [block]);
  });

test("only the original session and chat recover the strip, and then only once", async (t) => {
  delete globalThis[STRIP];
  t.after(() => delete globalThis[STRIP]);
  setEnv(t, { PI_CODING_AGENT_DIR: tempDir(t), REX_BLOCK: FakeRex.PI });
  const saved = (id) =>
    SavedPanes.for({ dataDir: "my-plugin" }, { mode: "tui", sessionManager: { getSessionId: () => id } });
  const { foreground } = shell(t);
  const fake = new FakeRex();
  const rex = new RexClient({ exec: fake.exec(), block: fake.self });
  const strip = new SideStrip(rex);
  const mark = saved("chat").mark({ key: "board", target: "team" });
  const program = { label: "Swarm", command: ["true"], mark };
  const board = await strip.open(program);
  const closed = await strip.open({ ...program, mark: saved("chat").mark({ key: "closed" }) });
  fake.drop(closed);
  fake.restart({ [board]: { foreground, ancestors: [] } });
  assert.equal(saved("chat").pending, true);
  assert.deepEqual(await saved("chat").leftovers(rex), [], "a reload did not leave a shell");
  delete globalThis[STRIP];
  assert.equal(saved("other").pending, false);
  process.env.REX_BLOCK = "block:other";
  assert.equal(saved("chat").pending, false);
  process.env.REX_BLOCK = FakeRex.PI;
  assert.deepEqual(await saved("chat").leftovers(rex), [{ key: "board", target: "team", block: board }]);
  const next = await strip.replace(board, program);
  assert.deepEqual(fake.panes, [next]);
  assert.deepEqual(await saved("chat").leftovers(rex), []);
  await strip.close(next);
  assert.equal(saved("chat").pending, false);
});

test("a session that was never resumed in its pane leaves its record for a month, not for good", async (t) => {
  const agentDir = tempDir(t);
  setEnv(t, { PI_CODING_AGENT_DIR: agentDir, REX_BLOCK: FakeRex.PI });
  const folder = join(agentDir, "my-plugin", "rex");
  const records = () => (existsSync(folder) ? readdirSync(folder) : []);
  /** A pane of a session; returns the name of its record. */
  const open = (id) => {
    const before = records();
    SavedPanes.for({ dataDir: "my-plugin" }, { mode: "tui", sessionManager: { getSessionId: () => id } })
      .mark({ key: "board" })
      .save("block:" + id);
    return records().find((name) => !before.includes(name));
  };
  const [old, recent] = ["old", "recent"].map(open);
  const age = (name, days) => utimesSync(join(folder, name), new Date(), new Date(Date.now() - days * 86_400_000));
  age(old, 31);
  age(recent, 29);
  const next = open("next");
  await until(() => !records().includes(old), "the old record to go");
  assert.deepEqual(records().toSorted(), [recent, next].toSorted());
});

test("without an answer from Rex nothing is taken for a leftover", async (t) => {
  const { rex, block, fake } = await pane(t, () => ({ foreground: null }));
  fake.answer = () => {
    throw new Error("no Rex server is running");
  };
  assert.equal(await isLeftOver(rex, block), false);
});
