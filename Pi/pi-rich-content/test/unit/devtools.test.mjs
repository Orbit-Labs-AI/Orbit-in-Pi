import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { DevTools } from "../../src/host/devtools.mjs";
import { VisualBrowser } from "../../src/pictures/visual-browser.mjs";

function pipe(t, maxBytes) {
  const child = new EventEmitter();
  const input = new PassThrough({ highWaterMark: 1 });
  const output = new PassThrough();
  const signals = [];
  child.stdio = [null, null, null, input, output];
  child.exitCode = child.signalCode = null;
  child.kill = (signal) => signals.push(signal);
  t.after(() => child.emit("exit"));
  const browser = new DevTools(child, { maxBytes });
  return { browser, child, input, output, signals };
}

test("DevTools separates events and out-of-order replies across a split UTF-8 character", async (t) => {
  const { browser, output } = pipe(t);
  const events = [];
  browser.listen("page", (name, data) => events.push([name, data]));
  const first = browser.call("First");
  const second = browser.call("Second");
  const bytes = Buffer.from('{"id":2,"result":"✓"}\0{"sessionId":"page","method":"Ready"}\0{"id":1,"result":42}\0');
  const cut = bytes.indexOf("✓") + 1;
  output.write(bytes.subarray(0, cut));
  output.write(bytes.subarray(cut));
  assert.deepEqual(await Promise.all([first, second]), [42, "✓"]);
  assert.deepEqual(events, [["Ready", {}]]);
});

test("the outbound limit counts encoded bytes and data still waiting in the pipe", async (t) => {
  const { browser, input, output } = pipe(t, 80);
  const large = browser.call("Draw", { text: "✓".repeat(16) });
  input.write(Buffer.alloc(50));
  const backlogged = browser.call("Next");
  const queued = input.writableLength;
  output.emit("close");
  await Promise.all([assert.rejects(large, /pipe is full/), assert.rejects(backlogged, /pipe is full/)]);
  assert.equal(queued, 50);
});

test("an oversized reply ends every session without waiting for the killed process to exit", async (t) => {
  const { browser, input, output, signals } = pipe(t, 100);
  const ended = [];
  for (const id of ["a", "b"]) browser.listen(id, (name) => ended.push([id, name]));
  const pending = assert.rejects(browser.call("Draw"), /Chrome has ended/);
  output.write(Buffer.alloc(80, 1));
  assert.equal(browser.running, true);
  output.write(Buffer.alloc(21, 1));
  assert.deepEqual(signals, ["SIGKILL"]);
  assert.equal(browser.running, false);
  assert.ok(input.destroyed && output.destroyed);
  await pending;
  await assert.rejects(browser.call("Next"), /Chrome has ended/);
  output.emit("close");
  assert.deepEqual(ended, [
    ["a", "Browser.ended"],
    ["b", "Browser.ended"],
  ]);
});

test("a pipe error rejects all commands and reports the end only once, even when Chrome exits later", async (t) => {
  const { browser, child, input, output } = pipe(t);
  const events = [];
  browser.listen("", (method) => events.push(method));
  const calls = ["First", "Second"].map((method) => assert.rejects(browser.call(method), /Chrome has ended/));
  input.emit("error", new Error("closed"));
  child.emit("exit");
  await Promise.all(calls);
  assert.deepEqual(events, ["Browser.ended"]);
  assert.ok(output.destroyed);
});

test("the diagram browser waits for process exit, not the earlier acknowledgement of Browser.close", async (t) => {
  const { child, browser, input, output, signals } = pipe(t);
  const visual = new VisualBrowser();
  Object.assign(visual, { child, browser });
  const closing = visual.dispose();
  const { id, method } = JSON.parse(input.read().toString().slice(0, -1));
  assert.equal(method, "Browser.close");
  output.write(JSON.stringify({ id, result: {} }) + "\0");
  await setImmediate();
  child.exitCode = 0;
  child.emit("exit");
  await closing;
  assert.deepEqual(signals, []);
});

test("a diagram browser that exits on SIGTERM leaves no shutdown timer behind", async (t) => {
  const { child, browser, signals } = pipe(t);
  const visual = new VisualBrowser({ closeMs: 1 });
  Object.assign(visual, { child, browser });
  child.kill = (signal) => {
    signals.push(signal);
    child.signalCode = signal;
    child.emit("exit");
  };
  const timers = () => process.getActiveResourcesInfo().filter((type) => type === "Timeout").length;
  const before = timers();
  await visual.dispose();
  assert.deepEqual(signals, ["SIGTERM"]);
  assert.equal(timers(), before);
});
