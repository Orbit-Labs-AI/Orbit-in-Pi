import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { host } from "../host.mjs";
import { connectTarget, isLoopback } from "../network.mjs";
import { tempDir, writeFiles } from "./support.mjs";

const isolate = new URL("../isolate.mjs", import.meta.url).href;

function cleanEnv() {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(PI_TEST_|PI_CODING_AGENT_DIR$|PI_OFFLINE$|NODE_OPTIONS$|NODE_TEST_CONTEXT$)/.test(name),
    ),
  );
}

function node(cwd, args, env = {}) {
  const result = spawnSync(process.execPath, args, { cwd, encoding: "utf8", env: { ...cleanEnv(), ...env } });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

test("each test process gets a throw-away offline agent directory that is gone afterwards", (t) => {
  const out = node(tempDir(t), [
    `--import=${isolate}`,
    "-e",
    "console.log(JSON.stringify({ dir: process.env.PI_CODING_AGENT_DIR, offline: process.env.PI_OFFLINE, exists: require('node:fs').existsSync(process.env.PI_CODING_AGENT_DIR) }))",
  ]);
  const { dir, offline, exists } = JSON.parse(out);
  assert.equal(offline, "1");
  assert.equal(exists, true);
  assert.match(dir, /pi-test-agent-/);
  assert.equal(existsSync(dir), false);
});

test("a test file gets its own directory and the processes it starts keep it", (t) => {
  const dir = writeFiles(tempDir(t), {
    "runner.mjs": [
      'import { spawnSync } from "node:child_process";',
      'const file = spawnSync(process.execPath, ["file.mjs"], { encoding: "utf8", env: { ...process.env, NODE_TEST_CONTEXT: "child-v8" } });',
      "console.log(JSON.stringify({ runner: process.env.PI_CODING_AGENT_DIR, ...JSON.parse(file.stdout) }));",
    ].join("\n"),
    "file.mjs": [
      'import { spawnSync } from "node:child_process";',
      'const child = spawnSync(process.execPath, ["child.mjs"], { encoding: "utf8" });',
      "console.log(JSON.stringify({ file: process.env.PI_CODING_AGENT_DIR, ...JSON.parse(child.stdout) }));",
    ].join("\n"),
    "child.mjs": [
      'const blocked = await fetch("http://192.0.2.1:8080/").then(() => "reached", (error) => error.cause?.code);',
      "console.log(JSON.stringify({ child: process.env.PI_CODING_AGENT_DIR, blocked }));",
    ].join("\n"),
  });
  const { runner, file, child, blocked } = JSON.parse(node(dir, [`--import=${isolate}`, "runner.mjs"]));
  assert.notEqual(file, runner);
  assert.equal(child, file);
  assert.equal(blocked, "ERR_TEST_NETWORK_BLOCKED");
});

test("node --test gives every test file its own directory, and a process a test starts keeps the one it is given", (t) => {
  const probe = (name) =>
    [
      'import { spawnSync } from "node:child_process";',
      'import { writeFileSync } from "node:fs";',
      'import test from "node:test";',
      'const read = (env) => spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.env.PI_CODING_AGENT_DIR))"], { encoding: "utf8", env }).stdout;',
      `test("${name}", () => writeFileSync("${name}.json", JSON.stringify({`,
      "  file: process.env.PI_CODING_AGENT_DIR,",
      "  inherited: read(process.env),",
      '  explicit: read({ ...process.env, PI_CODING_AGENT_DIR: "/wanted" }),',
      '  bare: read({ PATH: process.env.PATH, NODE_OPTIONS: process.env.NODE_OPTIONS, PI_CODING_AGENT_DIR: "/wanted" }),',
      "})));",
    ].join("\n");
  const dir = writeFiles(tempDir(t), { "a.test.mjs": probe("a"), "b.test.mjs": probe("b") });
  const run = spawnSync(process.execPath, [`--import=${isolate}`, "--test", "a.test.mjs", "b.test.mjs"], {
    cwd: dir,
    encoding: "utf8",
    env: cleanEnv(),
  });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const [a, b] = ["a", "b"].map((name) => JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8")));
  assert.match(a.file, /pi-test-agent-/);
  assert.notEqual(a.file, b.file);
  for (const result of [a, b]) {
    assert.equal(result.inherited, result.file);
    assert.equal(result.explicit, "/wanted");
    assert.equal(result.bare, "/wanted");
  }
});

test("a test file sees no tool settings or terminal context of its host, and a test can still set them", (t) => {
  const dir = writeFiles(tempDir(t), {
    "env.test.mjs": [
      'import { spawnSync } from "node:child_process";',
      'import { writeFileSync } from "node:fs";',
      'import test from "node:test";',
      'const pick = (env) => Object.fromEntries(["PI_BACKGROUND_TASK_REX_PANES", "ORBIT_AGY_BIN", "RICH_MARKDOWN_BROWSER", "REX_BLOCK", "TMUX", "PI_SDK_PATH"].map((name) => [name, env[name] ?? null]));',
      'const child = (env) => JSON.parse(spawnSync(process.execPath, ["-e", "process.stdout.write(JSON.stringify(process.env))"], { encoding: "utf8", env }).stdout);',
      'test("env", () => writeFileSync("env.json", JSON.stringify({ file: pick(process.env), given: pick(child({ ...process.env, REX_BLOCK: "fake-block" })) })));',
    ].join("\n"),
  });
  const run = spawnSync(process.execPath, [`--import=${isolate}`, "--test", "env.test.mjs"], {
    cwd: dir,
    encoding: "utf8",
    env: {
      ...cleanEnv(),
      PI_BACKGROUND_TASK_REX_PANES: "off",
      ORBIT_AGY_BIN: "/x/agy",
      RICH_MARKDOWN_BROWSER: "/x/chrome",
      REX_BLOCK: "block:1",
      TMUX: "/tmp/tmux,1,0",
      PI_SDK_PATH: "/sdk/index.js",
    },
  });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const { file, given } = JSON.parse(readFileSync(join(dir, "env.json"), "utf8"));
  assert.deepEqual(file, {
    PI_BACKGROUND_TASK_REX_PANES: null,
    ORBIT_AGY_BIN: null,
    RICH_MARKDOWN_BROWSER: null,
    REX_BLOCK: null,
    TMUX: null,
    PI_SDK_PATH: "/sdk/index.js",
  });
  assert.equal(given.REX_BLOCK, "fake-block");
});

test("neither a test nor a Pi it starts reaches what the user has copied", (t) => {
  const code = `
    const { getNativeClipboard } = require("node:module").createRequire(${JSON.stringify(host().sdkEntry)})("@earendil-works/pi-tui");
    const helper = getNativeClipboard();
    // Without the guard this test must not do the damage itself.
    const native = helper && /native code/.test(helper.setText);
    const copy = async () => (await helper.setText("of a test"), helper.getText());
    (helper && !native ? copy() : Promise.resolve(null)).then((text) => console.log(JSON.stringify({ helper: !!helper, native, text })));
  `;
  for (const guard of [isolate, new URL("../testkit/guard.mjs", import.meta.url).href]) {
    const { helper, native, text } = JSON.parse(node(tempDir(t), [`--import=${guard}`, "-e", code]));
    if (process.platform === "darwin") assert.equal(helper, true);
    if (helper) assert.deepEqual([native, text], [false, "of a test"], guard);
  }
});

test("loopback servers and Unix sockets stay reachable", (t) => {
  const dir = tempDir(t);
  const code = [
    'import http from "node:http";',
    'import net from "node:net";',
    'const server = http.createServer((_req, res) => res.end("ok")).listen(0, "127.0.0.1");',
    'await new Promise((resolve) => server.once("listening", resolve));',
    "const body = await (await fetch(`http://127.0.0.1:${server.address().port}/`)).text();",
    "const socket = `${process.env.PI_CODING_AGENT_DIR}/s.sock`;",
    "const unix = net.createServer((connection) => connection.end()).listen(socket);",
    'await new Promise((resolve) => unix.once("listening", resolve));',
    'await new Promise((resolve, reject) => net.connect(socket).once("connect", resolve).once("error", reject));',
    "server.close(); unix.close();",
    "console.log(body);",
  ].join("\n");
  writeFiles(dir, { "loopback.mjs": code });
  assert.equal(node(dir, [`--import=${isolate}`, join(dir, "loopback.mjs")]), "ok");
});

test("connect targets are read from every argument form of net.Socket#connect", () => {
  assert.deepEqual(connectTarget([[{ host: "example.com", port: 443 }, () => {}]]), {
    path: undefined,
    host: "example.com",
    port: 443,
  });
  assert.deepEqual(connectTarget([80, "example.com"]), { host: "example.com", port: 80 });
  assert.deepEqual(connectTarget(["8080"]), { host: "localhost", port: 8080 });
  assert.deepEqual(connectTarget(["/tmp/x.sock"]), { path: "/tmp/x.sock" });
  assert.deepEqual(connectTarget([{ path: "/tmp/y.sock" }]), { path: "/tmp/y.sock", host: undefined, port: undefined });
  for (const host of [
    "localhost",
    "127.0.0.1",
    "127.1.2.3",
    "::1",
    "[::1]",
    "::ffff:127.0.0.1",
    "app.localhost",
    undefined,
  ])
    assert.equal(isLoopback(host), true, String(host));
  for (const host of ["example.com", "10.0.0.1", "192.0.2.1", "::2"]) assert.equal(isLoopback(host), false, host);
});
