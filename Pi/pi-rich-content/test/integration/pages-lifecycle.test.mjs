import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { Chrome } from "../../src/browser/chrome.ts";
import { UserGestures } from "../../src/browser/gestures.ts";
import { PageControls } from "../../src/browser/page-input.ts";
import { PageSession } from "../../src/browser/page-session.ts";
import { Screencast } from "../../src/browser/screencast.ts";
import { at, fixture } from "../support/pages.mjs";
import { writePdf } from "../support/pdf.mjs";

test("two documents opening on a cold browser share one Chrome and both stay usable", async (t) => {
  const f = fixture(t);
  const launch = t.mock.method(Chrome, "launch");
  const html = f.write("web.html", "<h1>One</h1>");
  writePdf(join(f.directory, "scan.pdf"));
  const opened = await Promise.allSettled([f.open("web.html"), f.open("scan.pdf")]);
  for (const result of opened) if (result.status === "rejected") throw result.reason;
  const [web, scan] = opened.map((r) => r.value);
  assert.equal(launch.mock.callCount(), 1);
  assert.equal(await f.browser.page(html), web);
  assert.match(await f.text(web), /One/);
  assert.match(await f.text(scan), /First chapter/);
  assert.equal(web.inUse, false);
  await web.show({ widthPx: 800, heightPx: 600 }, () => 0);
  assert.equal(web.inUse, false, "display alone is not user input");
  await f.click(web, 20, 20);
  assert.equal(web.inUse, true);
});

test("a browser opened only for an artifact report shuts down after being idle", async (t) => {
  const f = fixture(t, { idleMs: 100 });
  const page = await f.browser.page(f.write("report.html", "<h1>One</h1>"));
  await until(() => page.closed, "Chrome releases the unseen page", { timeoutMs: 2000 });
});

test("when two windows overlap, a download belongs to the page where the user clicked Save", async (t) => {
  const saved = [];
  const f = fixture(t, { saved: (file, path) => saved.push([file, path]) });
  const first = await f.open("first.html", "<p>Report</p>");
  f.browser.use(first.file, true);
  const second = await f.open(
    "second.html",
    '<a download="report.txt" href="data:text/plain,report" style="position:fixed;inset:0">Save</a>',
  );
  f.browser.use(second.file, true);
  await f.click(second, 20, 20);
  await until(() => saved.length || f.log.length, "the download is handled");
  assert.deepEqual(saved, [[second.file, join(f.directory, "report.txt")]]);
});

test("a setup error after Chrome creates a target closes it and removes its listener before retry", async (t) => {
  const f = fixture(t);
  const original = PageSession.prototype.call;
  let lost,
    closed = false,
    unlistened = false;
  const close = PageSession.prototype.closeWindow;
  const subscribe = PageSession.prototype.listenTo;
  t.mock.method(PageSession.prototype, "listenTo", function (cb) {
    const unlisten = subscribe.call(this, cb);
    return () => {
      if (this === lost) unlistened = true;
      unlisten();
    };
  });
  t.mock.method(PageSession.prototype, "closeWindow", function () {
    if (this === lost) closed = true;
    return close.call(this);
  });
  t.mock.method(PageSession.prototype, "call", async function (method, ...rest) {
    if (!lost && method === "Runtime.enable") {
      lost = this;
      throw new Error("setup stopped");
    }
    return original.call(this, method, ...rest);
  });
  await assert.rejects(f.open("sample.html", "<p>Recovered</p>"), /setup stopped/);
  await until(() => closed && unlistened, "failed tab and listener released", { timeoutMs: 1000 });
  assert.match(await f.text(await f.open("sample.html")), /Recovered/);
});

test("a drag lets go after the pending move and both final moves, never before them", async () => {
  const events = [];
  const held = Promise.withResolvers();
  const first = Promise.withResolvers();
  const controls = new PageControls(
    {
      async call(method, params) {
        assert.equal(method, "Input.dispatchMouseEvent");
        const { type, x, buttons } = params;
        events.push([type, x, buttons]);
        if (events.length === 1) {
          first.resolve();
          await held.promise;
        }
      },
    },
    new UserGestures(),
  );
  const moving = controls.move(at(10, 1), 1);
  await first.promise;
  const release = controls.release(at(40, 1), 1, true);
  held.resolve();
  await Promise.all([moving, release]);
  assert.deepEqual(events, [
    ["mouseMoved", 10, 1],
    ["mouseMoved", 41, 1],
    ["mouseMoved", 40, 1],
    ["mouseReleased", 40, 0],
  ]);
});

test("hiding a page during a screencast restart wins over the late stop acknowledgement", async () => {
  const calls = [];
  const held = Promise.withResolvers(),
    stopping = Promise.withResolvers();
  const cast = new Screencast(
    {
      async call(method) {
        calls.push(method);
        if (calls.length === 2) {
          stopping.resolve();
          await held.promise;
        }
      },
    },
    () => 0,
  );
  await cast.start({ widthPx: 400, heightPx: 320 }, () => 0);
  const restart = cast.restart();
  await stopping.promise;
  const hide = cast.stop();
  held.resolve();
  await Promise.all([restart, hide]);
  assert.equal(cast.running, false);
  assert.equal(calls.at(-1), "Page.stopScreencast");
});
