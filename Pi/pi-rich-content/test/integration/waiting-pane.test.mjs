import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readLines, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { Terminal } from "../../../../scripts/pi/testkit/terminal.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { PANE_PROGRAM } from "../../src/pane/exec.ts";

const ID = randomUUID();
const TOKEN = randomUUID();
const view = { key: "page:/a/plans.html", title: "Plans", stand: { place: "pane", block: "block:7" } };

/** The program as Rex starts it again: in the plugin's folder, in the pane it was in before. */
function waiting(t, { record = view, block = "block:7", node = [] } = {}) {
  const data = tempDir(t);
  if (record) writeFiles(data, { [`viewer/${ID}.json`]: record });
  const log = join(data, "rex.log");
  const rex = `require("fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + "\\n")`;
  writeFileSync(join(data, "rex"), `#!${process.execPath}\n${rex}\n`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${data}:${process.env.PATH}`, REX_BLOCK: block, OSC7577_TOKEN: TOKEN };
  const program = [process.execPath, ...node, PANE_PROGRAM, "--resume", ID];
  // The pause leaves time to listen to what it writes.
  const command = ["/bin/sh", "-c", 'sleep 0.3; exec "$@"', "sh", ...program];
  const pane = Terminal.start(t, { command, env, cwd: data, columns: 60, rows: 12 });
  const written = join(data, "written");
  pane.tmux("pipe-pane", "-o", `cat > '${written}'`);
  return {
    data,
    pane,
    state: join(data, "viewer", `${ID}.json`),
    closed: () => until(() => readLines(log).length, "it asks Rex to close its pane").then(() => readLines(log)),
    calls: () => readLines(log),
    written: () => (existsSync(written) ? readFileSync(written, "utf8") : ""),
  };
}

const CLOSE = [["--autostart=false", "block", "close", "block:7"]];

test("a pane that is back before Pi says what it waits for, and tells Rex how to bring it back the next time", async (t) => {
  const f = waiting(t);
  await f.pane.see(/^ Plans\n Waiting for Pi · q closes this pane$/m);
  const [, body, mac] = /\x1b\]7577;(.*):mac=([0-9a-f]{64})\x1b\\/.exec(f.written());
  assert.equal(mac, createHash("sha256").update(`${body}:${TOKEN}`).digest("hex"));
  const report = Object.fromEntries(body.split(":").map((pair) => pair.split(/=(.*)/s)));
  const decoded = (text) => Buffer.from(text, "base64").toString();
  assert.deepEqual(report.argv.split(",").map(decoded), ["node", PANE_PROGRAM, "--resume", ID]);
  assert.equal(decoded(report.cwd), f.data);
  assert.ok(Math.abs(Number(report.time) - Date.now() / 1000) < 30);
  assert.deepEqual(f.calls(), [], "it stays");
});

test("q closes a waiting pane for good, also for the Pi that comes later", async (t) => {
  const f = waiting(t);
  await f.pane.see("Waiting for Pi");
  f.pane.type("x");
  f.pane.type("q");
  assert.deepEqual(await f.closed(), CLOSE);
  assert.equal(existsSync(f.state), false);
});

test("closing a waiting pane cannot erase a viewer that has just opened elsewhere", async (t) => {
  const f = waiting(t);
  await f.pane.see("Waiting for Pi");
  writeFiles(f.data, { [`viewer/${ID}.json`]: { ...view, stand: { place: "dock" } } });
  f.pane.key("Escape");
  assert.deepEqual(await f.closed(), CLOSE);
  assert.equal(existsSync(f.state), true);
});

test("a pane goes by itself once Pi has the viewer elsewhere, wants none, or does not come back", async (t) => {
  const there = waiting(t);
  await there.pane.see("Waiting for Pi");
  writeFiles(there.data, { [`viewer/${ID}.json`]: { ...view, stand: { place: "pane", block: "block:9" } } });
  assert.deepEqual(await there.closed(), CLOSE);
  assert.ok(existsSync(there.state), "the viewer that is open now is still remembered");

  assert.deepEqual(await waiting(t, { record: null }).closed(), CLOSE);

  const hurry = "const { setTimeout: wait } = globalThis; globalThis.setTimeout = (run, ms) => wait(run, ms / 200);";
  const alone = waiting(t, { node: ["--import", `data:text/javascript,${encodeURIComponent(hurry)}`] });
  await alone.pane.see("Waiting for Pi");
  assert.deepEqual(await alone.closed(), CLOSE);
  assert.ok(existsSync(alone.state), "a Pi that comes later opens it again");
});

test("a title can neither draw over the terminal nor leave the line", async (t) => {
  const title = `\x1b[2J\x9b31mPlans \u202e${"long ".repeat(40)}`;
  const f = waiting(t, { record: { ...view, title } });
  await f.pane.see(/^ \[2J31mPlans long long .*\n Waiting for Pi/m);
  const [, drawn] = /\x1b\[2;2H([^\x1b]*)/.exec(f.written());
  assert.doesNotMatch(drawn, /[\x00-\x1f\x7f-\x9f\u202e]/);
});
