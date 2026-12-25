import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { Chrome } from "../../src/browser/chrome.ts";
import { PageSession } from "../../src/browser/page-session.ts";
import { start } from "../../src/pane/window.ts";
import { Browsers } from "../../src/viewer/browsers.ts";
import { fixture } from "../support/pages.mjs";
import { PNG } from "../support/viewer.mjs";

test("a private browser window accepts a genuine click, not a page's own click or a second send", async (t) => {
  const launch = Chrome.launch;
  t.mock.method(Chrome, "launch", (options) => {
    assert.equal(options.window, true);
    return launch({ ...options, window: false });
  });
  const opening = t.mock.method(PageSession, "open");
  const f = fixture(t, { window: true, online: () => false });
  const file = f.write(
    "choices.html",
    `<button id="b" style="position:fixed;inset:0;width:100%"
    onclick="artifact.send('first'); artifact.send('second');">Choose</button>
    <script>b.click(); document.title = typeof globalThis.__piWindowInput;</script>`,
  );
  const page = await f.browser.page(file);
  await page.refresh();
  const session = await opening.mock.calls[0].result;
  assert.equal(await session.evaluate("document.title"), "undefined", "the input binding is not in the page's world");
  assert.deepEqual(
    f.log.filter(([action]) => action === "send"),
    [],
  );
  for (const type of ["mousePressed", "mouseReleased"]) {
    await session.call("Input.dispatchMouseEvent", { type, x: 30, y: 30, button: "left", clickCount: 1 });
  }
  await until(() => f.log.some(([action]) => action === "send"), "a user click sends a choice");
  assert.deepEqual(
    f.log.filter(([action]) => action === "send"),
    [["send", "first"]],
  );
  assert.doesNotMatch((await page.describe()).text, /undefined/);
  assert.ok(page.problems.some((message) => /One click sends/.test(message)));
});

test("closing a native browser window retires the target so reopening the file gets a live page", async (t) => {
  const launch = Chrome.launch;
  t.mock.method(Chrome, "launch", (options) => launch({ ...options, window: false }));
  const targets = t.mock.method(PageSession, "open");
  const f = fixture(t, { window: true, online: () => false });
  const first = await f.open("report.html", "<p>Results");
  await (await targets.mock.calls[0].result).closeWindow();
  await until(() => first.closed, "the native window detached", { timeoutMs: 2000 });
  const second = await f.open("report.html");
  assert.notEqual(second, first);
  assert.match(await f.text(second), /Results/);
});

function windowFixture(t) {
  const folder = tempDir(t),
    actions = [];
  const launch = Chrome.launch;
  t.mock.method(Chrome, "launch", (opts) => launch({ ...opts, window: false }));
  const targets = t.mock.method(PageSession, "open");
  const calls = t.mock.method(PageSession.prototype, "callNow");
  const chat = { send: (text) => actions.push(text), notice: (text) => actions.push(text) };
  const browsers = new Browsers(
    folder,
    { executable: () => undefined, online: () => false, scale: () => 1, appearance: () => "dark" },
    true,
  );
  const { display } = start("window", { cwd: folder }, chat, () => actions.push("closed"), browsers);
  t.after(() => display.dispose());
  const page = (html) => {
    const path = join(folder, "demo.html");
    writeFileSync(path, html);
    return { start: { kind: "page", key: "page", title: "Demo", path, pictures: [] } };
  };
  return { display, targets, calls, actions, page };
}

test("repeated clicks raise one window per picture, and closing the last one ends the display", async (t) => {
  const { display, targets, calls, actions } = windowFixture(t);
  const view = { start: { kind: "picture", data: PNG, mimeType: "image/png", title: "A" } };
  await display.show(view, true);
  await display.show(view, true);
  await display.show(view, true);
  assert.equal(targets.mock.callCount(), 1);
  assert.equal(calls.mock.calls.filter((c) => c.arguments[0] === "Page.bringToFront").length, 2);
  await (await targets.mock.calls[0].result).closeWindow();
  await until(() => actions.includes("closed"), "closing the last window ends the viewer");
  assert.equal(display.state, "closed");
});

test(
  "one burst of alerts yields one notice, and a real click leaves confirm to Chrome",
  { timeout: 15000 },
  async (t) => {
    const { display, page, actions, targets } = windowFixture(t);
    const view =
      page(`<button style="position:fixed;inset:0;width:100%" onclick="this.textContent='Answer: '+confirm('Do it?')">Ask</button>
    <script>for (let i=0;i<4;i++) alert('alert '+i)</script>`);
    await display.present(view, false);
    assert.deepEqual(actions, ["alert 0"]);
    const session = await targets.mock.calls[0].result;
    const dispatch = async (type) =>
      session.call("Input.dispatchMouseEvent", { type, x: 20, y: 20, button: "left", clickCount: 1 });
    await dispatch("mousePressed");
    const release = dispatch("mouseReleased");
    await until(() => session.waiting, "the browser awaits an answer");
    await session.callNow("Page.handleJavaScriptDialog", { accept: true });
    await release;
    await until(() => !session.waiting, "Chrome closed the dialog");
    const report = await display.present(view, false);
    assert.match(report.text, /Answer: true/);
    assert.deepEqual(report.problems, []);
  },
);
