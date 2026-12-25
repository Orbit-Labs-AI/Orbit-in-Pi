import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { inspectPage } from "../../src/artifacts/inspect.ts";
import { Chrome } from "../../src/browser/chrome.ts";
import { UserGestures } from "../../src/browser/gestures.ts";
import { PageActivity } from "../../src/browser/page-activity.ts";
import { PageControls } from "../../src/browser/page-input.ts";
import { PageServer } from "../../src/browser/page-server.ts";
import { PageSession } from "../../src/browser/page-session.ts";
import { Screencast } from "../../src/browser/screencast.ts";
import { documents } from "../support/documents.mjs";
import { at, fixture } from "../support/pages.mjs";
import { writePdf } from "../support/pdf.mjs";

test(
  "a live tool call returns at spawn and prepares one blank renderer before the model finishes writing",
  { timeout: 12000 },
  async (t) => {
    const f = fixture(t, { online: () => false });
    const launch = Chrome.launch;
    const proceed = Promise.withResolvers();
    const targets = t.mock.method(PageSession, "open");
    const launches = t.mock.method(Chrome, "launch", async (options, started) => {
      const browser = await launch(options, started);
      await proceed.promise;
      return browser;
    });
    assert.equal(launches.mock.callCount(), 0);
    await f.browser.warm();
    assert.equal(launches.mock.callCount(), 1);
    assert.equal(targets.mock.callCount(), 0);
    proceed.resolve();
    const target = await until(() => targets.mock.calls[0], "the first window opens while the model writes");
    const session = await target.result;
    assert.equal(await session.evaluate("location.href"), "about:blank");
    const page = await f.open("new.html", "<p>The finished page");
    assert.match(await f.text(page), /The finished page/);
    assert.equal(launches.mock.callCount(), 1);
    assert.equal(targets.mock.callCount(), 1);
  },
);

test("two documents opening on a cold browser share one Chrome and both stay usable", async (t) => {
  const f = fixture(t);
  const launch = t.mock.method(Chrome, "launch");
  const html = f.write("web.html", "<h1>One</h1>");
  writePdf(join(f.directory, "scan.pdf"));
  const opened = await Promise.allSettled([f.open("web.html"), f.open("scan.pdf")]);
  for (const result of opened) if (result.status === "rejected") throw result.reason;
  const [web, scan] = opened.map((r) => r.value);
  assert.equal(launch.mock.callCount(), 1);
  const chrome = await launch.mock.calls[0].result;
  const { targetInfos } = await chrome.call("Target.getTargets");
  assert.equal(targetInfos.filter(({ type }) => type === "page").length, 2, "no empty startup window");
  assert.equal(await f.browser.page(html), web);
  assert.match(await f.text(web), /One/);
  assert.match(await f.text(scan), /First chapter/);
  assert.equal(web.inUse, false);
  await web.show({ widthPx: 800, heightPx: 600 }, () => 0);
  assert.equal(web.inUse, false, "display alone is not user input");
  await f.click(web, 20, 20);
  assert.equal(web.inUse, true);
});

test("ending the session while Chrome starts closes both inherited pipes without creating a window", async (t) => {
  const f = fixture(t, { online: () => false });
  const input = new PassThrough(),
    output = new PassThrough();
  const child = Object.assign(new EventEmitter(), {
    stdio: [null, null, null, input, output],
    pid: 1,
    kill: assert.fail,
  });
  // A fork can keep both descriptors open after the browser exits.
  input.on("data", (chunk) => {
    const { id, method } = JSON.parse(chunk.toString().slice(0, -1));
    if (method === "Browser.close") child.emit("exit", 0);
    else output.write(JSON.stringify({ id, result: {} }) + "\0");
  });
  t.mock.method(childProcess, "spawn", () => child);
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const launch = Chrome.launch;
  const started = Promise.withResolvers(),
    finish = Promise.withResolvers();
  const windows = t.mock.method(PageSession, "open");
  t.mock.method(Chrome, "launch", async (options) => {
    const chrome = await launch(options);
    started.resolve(chrome);
    await finish.promise;
    return chrome;
  });
  const opening = f.browser.page(f.write("late.html", "Will not be shown"));
  const chrome = await Promise.race([started.promise, opening]);
  const closing = f.browser.dispose();
  finish.resolve();
  await assert.rejects(opening, /session has ended/);
  await closing;
  assert.equal(chrome.running, false);
  assert.equal(windows.mock.callCount(), 0);
  assert.equal(input.destroyed, true);
  assert.equal(output.destroyed, true);
});

test("the renderer confirms losing focus before freeze and wakes before it receives focus again", async () => {
  const events = [];
  const activity = new PageActivity(
    {
      open: true,
      waiting: false,
      async callNow(method, params) {
        const action = method === "Page.setWebLifecycleState" ? params.state : params.enabled ? "focus" : "blur";
        events.push(action);
        await Promise.resolve();
        events.push(action + " done");
      },
    },
    { save: async () => events.push("save"), hangs: assert.fail },
    false,
  );
  await activity.display(false);
  await activity.display(true);
  assert.deepEqual(events, [
    "save",
    "blur",
    "blur done",
    "frozen",
    "frozen done",
    "active",
    "active done",
    "focus",
    "focus done",
  ]);
});

test(
  "a page that hangs is put away and closed all the same, and gives the processor back",
  { timeout: 25_000 },
  async (t) => {
    const hang = async () => {
      const f = fixture(t);
      const page = await f.open(
        "loop.html",
        `<button style="position:fixed;inset:0;width:100%" onclick="artifact.send('begun');for(;;);">Go</button>`,
      );
      await page.show({ widthPx: 800, heightPx: 600 }, () => 0);
      void page.controls
        .press(at(100, 20), { width: 8, height: 20 }, 1)
        .then((point) => page.controls.release(point, 1))
        .catch(() => undefined);
      await until(() => f.log.some(([name]) => name === "send"), "the script is in its loop");
      return { f, page, since: performance.now() };
    };
    const hidden = async () => {
      const { f, page, since } = await hang();
      await page.hide();
      assert.ok(performance.now() - since < 8000, "nobody waits longer for it than a page may take to answer");
      assert.equal(page.closed, true, "it does not go on out of sight");
      assert.deepEqual(f.log.at(-1), ["notice", "The page does not respond."]);
      assert.notEqual(await f.browser.page(page.file), page, "opening it again starts a new one");
    };
    const closed = async () => {
      const { f, page, since } = await hang();
      void page.hide();
      await f.browser.release();
      assert.ok(performance.now() - since < 4000, "Pi does not wait for it when it quits");
    };
    await Promise.all([hidden(), closed()]);
  },
);

test("what played when its page was put away plays on, and what was paused stays paused", async (t) => {
  const f = documents(t);
  const wave = Buffer.alloc(44 + 16000, 128);
  wave.write("RIFF\0\0\0\0WAVEfmt ", 0, "latin1");
  wave.writeUInt32LE(36 + 16000, 4);
  for (const [value, size, offset] of [
    [16, 4, 16],
    [1, 2, 20],
    [1, 2, 22],
    [8000, 4, 24],
    [8000, 4, 28],
    [1, 2, 32],
    [8, 2, 34],
    [16000, 4, 40],
  ])
    wave.writeUIntLE(value, offset, size);
  wave.write("data", 36, "latin1");
  const source = `data:audio/wav;base64,${wave.toString("base64")}`;
  const page = await f.open(
    "sound.html",
    `<button onclick="song.play()">Play</button><audio id=song loop src="${source}"></audio><audio id=other src="${source}"></audio>`,
  );
  const show = () => page.show({ widthPx: 800, heightPx: 600 }, () => 0);
  const playing = (id) =>
    f.evaluate(`[document.getElementById("${id}").paused, document.getElementById("${id}").currentTime]`);
  await show();
  await f.click(page, "button");
  await until(async () => (await playing("song"))[1] > 0, "the song plays");
  await page.hide();
  assert.equal(page.activity.active, false);
  await show();
  const [, before] = await playing("song");
  await until(async () => {
    const [paused, now] = await playing("song");
    return !paused && now !== before;
  }, "the song goes on");
  assert.deepEqual(await playing("other"), [true, 0]);
});

test("a click counts for five seconds in which its page was on show", (t) => {
  let now = 1000;
  t.mock.method(performance, "now", () => now);
  const gestures = new UserGestures();
  gestures.begin(Promise.resolve({ filled: true }));
  now += 2000;
  gestures.hidden();
  now += 60_000;
  gestures.shown();
  now += 2999;
  assert.equal(gestures.recent, true);
  now += 1;
  assert.equal(gestures.recent, false);
});

test("turns of the wheel that come while Chrome is busy with the last one are added up, not sent beside it", async () => {
  const sent = [];
  let done;
  const session = {
    call(_method, { x, deltaX, deltaY }) {
      sent.push([x, deltaX, deltaY]);
      return new Promise((resolve) => {
        done = resolve;
      });
    },
  };
  const controls = new PageControls(session, new UserGestures());
  const turns = [controls.wheel(at(1, 1), 0, 20), controls.wheel(at(1, 1), 0, 20), controls.wheel(at(5, 5), 3, 20)];
  assert.deepEqual(sent, [[1, 0, 20]]);
  done();
  await until(() => sent.length === 2, "the rest");
  assert.deepEqual(sent.at(-1), [5, 3, 40]);
  done();
  await Promise.all(turns);
  const next = controls.wheel(at(1, 1), 0, -20);
  assert.deepEqual(sent.at(-1), [1, 0, -20]);
  done();
  await next;
  assert.equal(sent.length, 3);
});

test("a hidden window stops animation and resumes with the same document and storage", async (t) => {
  const f = documents(t);
  const page = await f.open(
    "clock.html",
    `<!doctype html><body><script>
    localStorage.loads = Number(localStorage.loads || 0) + 1;
    const state = document.body.dataset;
    state.loads = localStorage.loads;
    let tick = 0;
    function animate() { document.body.textContent = ++tick; requestAnimationFrame(animate); }
    animate();
    document.addEventListener('freeze', () => state.frozen = tick);
    document.addEventListener('resume', () => state.resumed = tick);
  </script>`,
  );
  const commands = t.mock.method(PageSession.prototype, "callNow");
  const size = { widthPx: 800, heightPx: 600 };
  let frames = 0;
  const show = () =>
    page.show(size, () => {
      frames++;
      return 0;
    });
  await show();
  await until(() => frames >= 2, "the clock moves");
  await page.hide();
  const hidden = frames;
  assert.equal(page.activity.active, false);
  const marks = t.mock.method(page.replies, "refresh");
  await f.browser.refreshMarks();
  assert.equal(marks.mock.callCount(), 0, "passage marks can wait until the page wakes");
  assert.equal(await f.browser.page(page.file), page, "reopening does not replace a frozen page");
  await show();
  assert.equal(marks.mock.callCount(), 1, "pending marks reach the reopened page");
  await until(() => frames > hidden, "the clock is visible again");
  const { frozen, resumed, loads } = await f.inspect("({...document.body.dataset})");
  assert.ok(Number(frozen) > 0, "the page received a freeze event");
  assert.equal(resumed, frozen, "the clock did not advance while hidden");
  assert.equal(loads, "1");
  await page.hide();
  await page.resize(800, 600);
  assert.equal(page.activity.active, false, "a size query is not a request to show a page");
  const report = await inspectPage(
    Promise.resolve(page),
    true,
    async () => {
      assert.ok(await f.inspect("!document.hidden"), "the report wakes the page");
      assert.equal(await f.inspect("localStorage.loads"), "1");
      await page.refresh();
    },
    () => "waiting",
  );
  assert.ok(report.picture, JSON.stringify(report.problems));
  assert.equal(page.activity.active, false, "the report released the page");
  await page.close();
  let state = "active";
  const frozenCalls = [];
  for (const {
    arguments: [method, params],
  } of commands.mock.calls) {
    if (method === "Page.setWebLifecycleState") state = params.state;
    else if (state === "frozen" && method === "Runtime.evaluate") frozenCalls.push(params.expression);
  }
  assert.deepEqual(frozenCalls, [], "neither reopening nor closing evaluates JavaScript on a frozen page");
});

for (const reader of [false, true])
  test(`hiding during ${reader ? "PDF drawing" : "navigation"} waits for the last read before freezing`, async (t) => {
    const f = documents(t);
    f.write("slow.js", "document.body.textContent='Loaded'; localStorage.ready='yes'");
    const path = reader
      ? writePdf(join(f.directory, "chapter.pdf"), 8 << 20)
      : f.write("slow.html", "<body>Loading<script src='slow.js'></script>");
    const page = await f.browser.page(path);
    const release = Promise.withResolvers();
    let held = false,
      ranges = 0;
    const answer = PageServer.prototype.answer;
    t.mock.method(PageServer.prototype, "answer", async function (request, frame) {
      const url = request.request.url;
      if (url.endsWith("/slow.js") || (url.includes("/.pi/source/") && ++ranges === 2)) {
        held = true;
        await release.promise;
      }
      return answer.call(this, request, frame);
    });
    const load = page.refresh();
    await until(() => held, "the reader asks for the delayed part");
    const work = reader ? (await load, page.drawn()) : load;
    try {
      await page.hide();
      assert.equal(await f.inspect("document.hidden"), false);
    } finally {
      release.resolve();
    }
    await work;
    assert.equal(page.activity.active, false);
    assert.match(await f.text(page), reader ? /First chapter/ : /Loaded/);
    assert.deepEqual(page.problems, []);
  });

test("a confirmation answered during hide cannot freeze a reopened page", async (t) => {
  const f = documents(t);
  const page = await f.open(
    "confirm.html",
    `<button onclick="confirm('Continue?')">Ask</button>
    <script>let n=0;(function tick(){document.body.dataset.tick=++n;requestAnimationFrame(tick)})()</script>`,
  );
  const show = () => page.show({ widthPx: 800, heightPx: 600 }, () => 0);
  await show();
  const press = f.click(page, "button");
  await until(() => page.waiting, "the page asks");
  await Promise.all([page.hide(), page.answer(false), page.resize(800, 600), press]);
  await show();
  assert.equal(await f.inspect("document.hidden"), false);
  const tick = await f.inspect("document.body.dataset.tick");
  await until(async () => (await f.inspect("document.body.dataset.tick")) !== tick, "animation resumes");
});

test("only a navigation that is still pending probes the renderer after scripts have begun", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const session = await PageSession.open({
    async openTarget() {
      return { targetId: "page", sessionId: "tab" };
    },
    async call() {},
  });
  const probe = t.mock.fn(async () => false);
  const navigate = () => session.navigate("about:blank", 10000, 2500, probe);
  const fast = navigate();
  session.loaded();
  assert.equal(await fast, true);
  t.mock.timers.tick(10000);
  assert.equal(probe.mock.callCount(), 0, "a finished load has nothing left to check");
  const blocked = navigate();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(probe.mock.callCount(), 0, "the initial blank window cannot answer on behalf of this script");
  t.mock.timers.tick(2500);
  assert.equal(await blocked, false);
  assert.equal(probe.mock.callCount(), 1);
});

test("a paint that times out is retried, while a completed paint is shared", async () => {
  let evaluations = 0;
  const session = await PageSession.open({
    async openTarget() {
      return { targetId: "page", sessionId: "tab" };
    },
    async call(method) {
      assert.equal(method, "Runtime.evaluate");
      if (!evaluations++) throw new Error("Runtime.evaluate did not answer.");
      return { result: { value: true } };
    },
  });
  await session.drawn(true);
  assert.equal(evaluations, 1);
  await Promise.all([session.drawn(true), session.drawn(true)]);
  await session.drawn(true);
  assert.equal(evaluations, 2);
});

test("quiet pages stop polling and the next input arms a fresh check", async (t) => {
  const f = fixture(t);
  const page = await f.open("quiet.html", "<p>A quiet page</p>");
  const checks = t.mock.method(page, "responds", async () => true);
  const first = Promise.withResolvers();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    await page.show({ widthPx: 800, heightPx: 600 }, () => {
      first.resolve();
      return 0;
    });
    await first.promise;
    t.mock.timers.tick(5000);
    await Promise.resolve();
    assert.equal(checks.mock.callCount(), 1);
    t.mock.timers.tick(30000);
    await Promise.resolve();
    assert.equal(checks.mock.callCount(), 1, "no activity, no further probes");
    await page.controls.wheel(at(120, 80), 0, 20);
    t.mock.timers.tick(5000);
    assert.equal(checks.mock.callCount(), 2);
  } finally {
    t.mock.timers.reset();
  }
});

test("wheel, key and document zoom free all occupied Chrome frame slots immediately", async (t) => {
  const f = fixture(t, { online: () => false });
  writePdf(join(f.directory, "pages.pdf"));
  const page = await f.open("pages.pdf");
  const start = t.mock.method(Screencast.prototype, "start");
  const call = PageSession.prototype.call;
  const receipts = [];
  t.mock.method(PageSession.prototype, "call", async function (method, params, ...args) {
    if (method === "Page.startScreencast" || method === "Page.stopScreencast") return;
    if (method === "Page.screencastFrameAck") return receipts.push(params.sessionId);
    return call.call(this, method, params, ...args);
  });
  let now = 5000;
  t.mock.method(performance, "now", () => now);
  for (const input of [
    () => page.controls.wheel(at(100, 100), 0, 20),
    () => page.controls.input({ kind: "text", text: "x" }),
    () => page.zoom(1),
  ]) {
    now += 500;
    receipts.length = 0;
    const seen = [];
    await page.show({ widthPx: 800, heightPx: 600 }, (data) => {
      seen.push(data);
      return 0;
    });
    const cast = start.mock.calls.at(-1).this;
    for (let id = 1; id <= 6; id++) cast.frame({ data: String(id), sessionId: id });
    assert.deepEqual(receipts, [1, 2, 3]);
    const done = input();
    assert.deepEqual(receipts, [1, 2, 3, 4, 5, 6]);
    cast.frame({ data: "response", sessionId: 7 });
    assert.deepEqual(seen, ["1", "2", "3", "response"]);
    await done;
  }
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
