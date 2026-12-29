import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { cleanUp } from "../testkit/cleanup.mjs";
import { tempDir, writeFiles } from "../testkit/files.mjs";
import { TERMINAL_PLATFORM } from "../testkit/terminal.mjs";

const testkit = (name) => new URL(`../testkit/${name}`, import.meta.url).href;

/** Pi's place in these tests: it says who and where it is, and does not mind that its terminal goes. */
const PROGRAM = `process.on("SIGHUP", () => {});
const { pid, ppid: parent } = process;
const server = require("node:child_process").execFileSync("/bin/ps", ["-o", "command=", "-p", String(parent)], { encoding: "utf8" });
const [, socket] = /-L (\\S+)/.exec(server);
require("node:fs").writeFileSync(process.argv[1], JSON.stringify({ pid, parent, socket, cwd: process.cwd() }));
setInterval(() => {}, 1000);`;

const suite = (log) => `import test from "node:test";
import { tempDir } from "${testkit("files.mjs")}";
import { Terminal } from "${testkit("terminal.mjs")}";
import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
test("a program in a terminal", async (t) => {
  const cwd = tempDir(t);
  Terminal.start(t, { command: [process.execPath, "-e", ${JSON.stringify(PROGRAM)}, "${log}"], env: { PATH: process.env.PATH }, cwd });
  while (!existsSync("${log}")) await delay(20);
  throw new Error("this test fails");
});`;

const running = (pid) => spawnSync("/bin/ps", ["-p", String(pid)]).status === 0;

test(
  "a test that ends takes its terminal, the program in it and its folder along, even when it fails",
  { skip: !TERMINAL_PLATFORM },
  (t) => {
    const root = tempDir(t);
    const log = join(root, "log.json");
    writeFiles(root, { "sample.test.mjs": suite(log) });
    const { stdout } = spawnSync(process.execPath, ["--test", join(root, "sample.test.mjs")], {
      encoding: "utf8",
      cwd: "/",
      env: { PATH: process.env.PATH, TMPDIR: root },
    });
    assert.match(stdout, /this test fails/);
    const { cwd, parent, pid, socket } = JSON.parse(readFileSync(log, "utf8"));
    assert.equal(running(pid), false, "the program");
    assert.equal(running(parent), false, "its tmux server");
    assert.equal(existsSync(join("/tmp", `tmux-${process.getuid()}`, socket)), false, "the file of its socket");
    assert.equal(existsSync(cwd), false, "the folder");
  },
);

test("what was set up last goes first, and one failure does not keep the rest from going", async () => {
  const hooks = [];
  const order = [];
  const t = { after: (hook) => hooks.push(hook) };
  cleanUp(t, () => order.push("folder"));
  cleanUp(t, () => {
    throw new Error("the model does not stop");
  });
  cleanUp(t, async () => order.push("terminal"));
  assert.equal(hooks.length, 1);
  await assert.rejects(hooks[0](), /the model does not stop/);
  assert.deepEqual(order, ["terminal", "folder"]);
});
