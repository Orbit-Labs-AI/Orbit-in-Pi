import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { setEnv, tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { Connection } from "../../src/pane/connection.ts";
import { placeFor } from "../../src/pane/place.ts";
import { fromPane, receive, send, toChat, toViewer } from "../../src/pane/protocol.ts";
import { handoff, resume } from "../../src/pane/reload.ts";
import { RemoteDisplay } from "../../src/pane/remote.ts";
import { viewerFor } from "../../src/pane/session.ts";
import { sessionScope } from "../support/scope.mjs";
import { viewerFixture } from "../support/viewer-stage.mjs";
import { dark } from "../support/viewer.mjs";
import { plainPng } from "../support/visual-fixtures.mjs";

const page = { kind: "page", key: "a", title: "A", path: "/a.html", pictures: [] };
const position = { index: 0, count: 1 };
const launch = { driver: "Rex", focus: false };

async function connect(t, start = () => {}) {
  const received = [],
    events = [];
  /** A terminal that takes a pane away and puts it back; `moves` says what it did. */
  const moves = [];
  const move = (what) => async (tell) => {
    moves.push(what);
    tell();
  };
  const program = {
    focus: async (where) => moves.push(where),
    screens: {
      hide: move("hide"),
      show: move("show"),
      pause() {},
      resume() {},
      reconcile() {},
      withdraw() {},
    },
    close: t.mock.fn(async () => {}),
  };
  let peer, directory;
  const viewer = Connection.open(launch, async (_, path) => {
    directory = dirname(path);
    assert.equal(statSync(directory).mode & 0o077, 0);
    peer = createConnection(path);
    receive(peer, toViewer, (message) => {
      received.push(message);
      if (message.type === "quit") peer.end();
    });
    await once(peer, "connect");
    await start(path);
    send(peer, { type: "ready" });
    return program;
  });
  await viewer.opened;
  viewer.listen({ message: (message) => events.push(message), lost: () => events.push("lost") });
  t.after(() => viewer.dispose());
  assert.equal(existsSync(directory), false);
  return { viewer, peer, received, events, program, moves };
}

test("turning off Pi images still allows a manual open in the private window", async (t) => {
  setEnv(t, { SSH_TTY: undefined, SSH_CONNECTION: undefined, SSH_CLIENT: undefined, DISPLAY: ":fixture" });
  const scope = sessionScope(tempDir(t), {
    ui: { theme: dark },
    api: { getSettings: () => ({ terminal: { showImages: false } }) },
    settings: { "viewer.place": "window" },
  });
  assert.equal(scope.surface.showImages, false);
  const place = placeFor(scope);
  assert.equal(place.place, "window");
  const { viewer, received } = await connect(t);
  const launch = t.mock.method(Connection, "open", (options) => {
    assert.equal(options.driver, "window");
    return viewer;
  });
  const gallery = await viewerFor(scope, { place, measure: assert.fail, quote: assert.fail });
  t.after(() => gallery.dispose());
  await gallery.warm(false);
  assert.equal(launch.mock.callCount(), 0, "no automatic window with terminal images disabled");
  await gallery.openItems([page], { by: "click" });
  assert.equal(launch.mock.callCount(), 1);
  const sent = await until(() => received.find((message) => message.type === "show"), "the file reaches the window");
  assert.equal(sent.item.path, page.path);
});

test("the dock draws the selected item when Pi has no module folder", async (t) => {
  setEnv(t, { PI_PACKAGE_DIR: tempDir(t) });
  const { scope, lines } = viewerFixture(t);
  const display = new RemoteDisplay({ scope, driver: "dock", chat: { notice: assert.fail } });
  t.after(() => display.dispose());
  const card = { kind: "card", key: "notes", title: "Notes", path: "/notes", detail: "Preview unavailable" };
  await display.show(viewOf(card), true);
  await until(() => {
    assert.equal(display.state, "shown", "the viewer stayed open");
    return lines().some((line) => line.includes(card.detail));
  }, "the selected card in the dock");
});

test("standalone Pi without Node explains how to open the file rather than retrying the split", async (t) => {
  Object.defineProperty(process.versions, "bun", { value: "standalone", configurable: true });
  t.after(() => delete process.versions.bun);
  setEnv(t, { PATH: "" });
  const display = displayFor(t);
  const need = /Node\.js.*PATH/;
  const report = await display.present(viewOf(page), false);
  assert.match(report.place.unavailable, need);
  await assert.rejects(display.show(viewOf(page), false), need);
  assert.equal(display.state, "closed");
});

test("Pi copies text for the viewer and reports the clipboard result in the same viewer", async (t) => {
  const { viewer, peer, received } = await connect(t);
  t.mock.method(Connection, "open", () => viewer);
  const scope = sessionScope(tempDir(t), { ui: { theme: dark } });
  const copy = t.mock.method(scope, "copy", async () => {});
  const gallery = await viewerFor(scope, { place: { place: "dock" }, quote: assert.fail });
  t.after(() => gallery.dispose());
  await gallery.openItems([page], { by: "click" });
  send(peer, { type: "copy", text: "First\nSecond" });
  await until(() => received.some((m) => m.type === "notice" && m.text === "Copied"), "clipboard confirmation");
  assert.deepEqual(copy.mock.calls[0].arguments, ["First\nSecond"]);
  copy.mock.mockImplementation(async () => {
    throw new Error("No clipboard");
  });
  send(peer, { type: "copy", text: "Again" });
  await until(() => received.some((m) => m.type === "notice" && /unavailable/.test(m.text)), "clipboard refusal");
});

test("Pi fits a large linked image for a private window before it leaves the host", async (t) => {
  setEnv(t, { SSH_TTY: undefined, SSH_CONNECTION: undefined, SSH_CLIENT: undefined, DISPLAY: ":fixture" });
  const { viewer, received } = await connect(t);
  t.mock.method(Connection, "open", () => viewer);
  const folder = tempDir(t);
  const scope = sessionScope(folder, { ui: { theme: dark } });
  const display = new RemoteDisplay({ scope, driver: "window", chat: { notice: assert.fail } });
  t.after(() => display.dispose());
  writeFileSync(join(folder, "large.png"), plainPng(3000, 1500));
  await display.show(viewOf({ kind: "link", key: "large", title: "Large", href: "large.png" }), false);
  const { item } = await until(() => received.find((m) => m.type === "show"), "the fitted image");
  assert.equal(item.kind, "picture");
  assert.equal(item.mimeType, "image/png");
  const bytes = Buffer.from(item.data, "base64");
  const width = bytes.readUInt32BE(16);
  assert.ok(width > 2000 && width < 3000);
  assert.ok(width * bytes.readUInt32BE(20) <= 4_000_000);
});

test("a large pasted picture crosses as one private snapshot, and closing the connection removes it", async (t) => {
  const { viewer, received } = await connect(t);
  const scope = sessionScope(tempDir(t), { ui: { theme: dark } });
  t.mock.method(Connection, "open", () => viewer);
  const display = new RemoteDisplay({ scope, driver: "Rex", chat: { notice: assert.fail } });
  t.after(() => display.dispose());
  const bytes = Buffer.alloc(900000, 123);
  const start = {
    kind: "picture",
    title: "Paste",
    key: "paste",
    mimeType: "image/jpeg",
    data: bytes.toString("base64"),
  };
  const view = { start, count: () => 1, index: () => 0 };
  await display.show(view, false);
  const { item } = await until(() => received.find((m) => m.type === "show"), "a snapshot");
  assert.ok(JSON.stringify(item).length < 1024);
  assert.equal(statSync(item.file).mode & 0o077, 0);
  assert.ok(readFileSync(item.file).equals(bytes));
  assert.equal(item.path, undefined, "no invented path in the title");
  await display.show(view, false);
  await until(() => received.filter((m) => m.type === "show").length === 2, "the image is selected again");
  assert.equal(received.at(-1).item.file, item.file);
  await display.dispose();
  assert.equal(existsSync(item.file), false);
});

test("two simultaneous chats cannot exchange events or reports even with the same request IDs", async (t) => {
  const [a, b] = await Promise.all([connect(t), connect(t)]);
  const reports = [a, b].map(({ viewer }) => viewer.present(page, false, position));
  await until(() => a.received.length && b.received.length, "each page reached its own viewer");
  for (const [name, connection] of [
    ["B", b],
    ["A", a],
  ]) {
    const { peer, received } = connection;
    const [request] = received;
    assert.equal(request.item.title, "A");
    const frame = Buffer.from(JSON.stringify({ v: 2, type: "send", title: name, text: "意见" }) + "\n");
    const split = frame.indexOf("意") + 1;
    peer.write(frame.subarray(0, split));
    peer.write(frame.subarray(split));
    send(peer, { type: "report", id: request.id, report: { place: "side", kept: false, problems: [], text: name } });
  }
  assert.deepEqual(
    (await Promise.all(reports)).map((value) => value.text),
    ["A", "B"],
  );
  assert.deepEqual(
    a.events.map((event) => [event.title, event.text]),
    [["A", "意见"]],
  );
  assert.equal(b.events[0].title, "B");
});

test("a second peer cannot seize a pane; a dead one releases pending tools without reconnecting", async (t) => {
  const f = await connect(t, async (path) => {
    const second = createConnection(path);
    await once(second, "close");
  });
  const answer = f.viewer.present(page, true, position);
  f.peer.destroy();
  await assert.rejects(answer, /closed/);
  assert.deepEqual(f.events, ["lost"]);
  assert.equal(f.viewer.live, false);
  assert.equal(f.program.close.mock.callCount(), 1);
});

test("protocol version, shape, length and page data are checked before delivery", async (t) => {
  for (const message of [
    { v: 1, type: "send", title: "Wrong", text: "version" },
    { v: 2, type: "quote", quote: { source: { kind: "page" }, text: true } },
    { v: 2, type: "send", title: "Long", text: "x".repeat(32001) },
    { v: 2, type: "report", id: 1, report: { place: "side", problems: [], kept: true, picture: "not a PNG" } },
    { v: 2, type: "select", index: 0.5 },
  ]) {
    const f = await connect(t);
    f.peer.write(JSON.stringify(message) + "\n");
    await once(f.peer, "close");
    assert.deepEqual(f.events, ["lost"]);
  }
  for (const bad of [
    { ...page, path: "relative" },
    { ...page, generated: 1 },
    { ...page, pictures: ["history"] },
  ])
    assert.equal(toViewer({ type: "show", item: bad, ...position }), undefined);
});

test("a pane can only lend a terminal and report valid sizes", () => {
  const terminal = { type: "terminal", tty: "/dev/ttys012", columns: 80, rows: 25 };
  for (const tty of [terminal.tty, "/dev/pts/10"])
    assert.deepEqual(fromPane({ ...terminal, tty }), { ...terminal, tty });
  for (const bad of [
    { ...terminal, tty: "/etc/passwd" },
    { ...terminal, tty: "/dev/pts/../null" },
    { ...terminal, rows: 0 },
    { type: "resize", columns: 10, rows: 1.1 },
    { type: "quit" },
    { type: "send", title: "Page", text: "Hello" },
  ])
    assert.equal(fromPane(bad), undefined);
});

test("a passage crosses with its comment and wish, and the marks go back with their numbers; anything else is refused", async (t) => {
  const source = { kind: "document", title: "a.md", path: "/a.md", place: "page 2", anchor: "[-1,0,3]" };
  const passage = { text: "Das 意见", source };
  const quote = { passages: [passage, { text: "North.", source }], comment: "Why?" };
  const f = await connect(t);
  send(f.peer, { type: "quote", quote: { ...quote, comment: "\x1b[31mWhy?  " }, aside: true });
  await until(() => f.events.length, "the passage arrives");
  assert.deepEqual(f.events, [{ v: 2, type: "quote", quote, aside: true }]);
  f.viewer.send({ type: "marks", quotes: [{ ...quote, id: 3 }] });
  await until(() => f.received.length, "the marks arrive");
  assert.deepEqual(f.received, [{ v: 2, type: "marks", quotes: [{ ...quote, id: 3 }] }]);
  const request = (changes) => ({ type: "quote", quote: { ...quote, ...changes }, aside: false });
  for (const remove of [undefined, true]) {
    const edit = request({ id: 3, ...(remove ? { remove } : {}) });
    assert.deepEqual(toChat(edit), edit);
  }
  for (const bad of [
    { type: "quote", quote },
    request({ id: 0 }),
    request({ id: 1.5 }),
    request({ remove: true }),
    request({ id: 3, remove: "yes" }),
    request({ comment: "x".repeat(128 * 1024 + 1) }),
    { type: "quote", quote: { ...quote, passages: [{ ...passage, source: { ...source, anchor: 4 } }] }, aside: false },
    {
      type: "quote",
      quote: { ...quote, passages: [{ ...passage, source: { ...source, kind: "answer" } }] },
      aside: false,
    },
  ])
    assert.equal(toChat(bad), undefined);
  for (const quotes of [undefined, [quote], [{ ...quote, id: -1 }], [{ ...quote, id: 1, passages: [] }]])
    assert.equal(toViewer({ type: "marks", quotes }), undefined, JSON.stringify(quotes));
  assert.deepEqual(toViewer({ type: "marks", quotes: [] }), { type: "marks", quotes: [] });
});

test("a pane that never connects is closed, and its private socket is removed", async (t) => {
  const started = Promise.withResolvers();
  const close = t.mock.fn(async () => {});
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const viewer = Connection.open(
    launch,
    async (_, path) => {
      started.resolve(dirname(path));
      return { close };
    },
    75,
  );
  const folder = await started.promise;
  t.mock.timers.tick(75);
  await assert.rejects(viewer.opened, /did not connect/);
  assert.equal(viewer.live, false);
  assert.equal(existsSync(folder), false);
  assert.equal(close.mock.callCount(), 1);
});

test("progress from a busy pane counts as a heartbeat even before its pong", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const f = await connect(t);
  t.mock.timers.tick(5000);
  await until(() => f.received.some((entry) => entry.type === "ping"), "heartbeat");
  send(f.peer, { type: "notice", text: "Opening the picture…" });
  await until(() => f.events.length, "the pane is working");
  t.mock.timers.tick(5000);
  assert.equal(f.viewer.live, true);
});

test("a hung pane is retired when it stops answering, even with a live socket", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const f = await connect(t);
  const report = f.viewer.present(page, false, position);
  t.mock.timers.tick(5000);
  await until(() => f.received.some((entry) => entry.type === "ping"), "heartbeat");
  t.mock.timers.tick(5000);
  await assert.rejects(report, /closed/);
  await until(() => f.program.close.mock.callCount() === 1, "a hung program was closed");
  assert.deepEqual(f.events, ["lost"]);
});

const scope = { agentDir: "/agent", ctx: { sessionManager: { getSessionId: () => "test" } } };
test("reload delivers held actions once, in order, within a bound", async (t) => {
  const { viewer, peer, events } = await connect(t);
  handoff(scope, { kind: "live", connection: viewer, key: "page", driver: "Rex" });
  const done = viewer.present(page, false, position);
  for (let i = 0; i < 35; i++) send(peer, { type: "send", text: "choice " + i, title: "Plans" });
  send(peer, { type: "report", id: 1, report: { place: "side", kept: true, problems: [] } });
  await done;
  assert.deepEqual(events, []);
  const saved = resume(scope);
  assert.equal(saved.connection, viewer);
  viewer.listen({ message: (m) => events.push(m.text), lost: () => events.push("lost") });
  assert.equal(events[0], "choice 0");
  assert.equal(events.at(-2), "choice 31");
  assert.match(events.at(-1), /Too many actions/);
  assert.equal(events.length, 33);
  viewer.listen({ message: assert.fail, lost: () => events.push("lost") });
  assert.equal(resume(scope), undefined);
});

test("only a fork of this exact session can take its viewer across a change of session ID", async (t) => {
  const { viewer } = await connect(t);
  const file = "/agent/work/session.jsonl";
  const before = { agentDir: "/agent", ctx: { sessionManager: { getSessionFile: () => file } } };
  handoff(before, { kind: "live", connection: viewer, key: "clicked", driver: "dock" });
  assert.equal(resume(scope), undefined);
  assert.equal(resume(scope, file + ".other"), undefined);
  assert.equal(resume(scope, file).connection, viewer);
  assert.equal(resume(before), undefined);
});

test("a fork that begins before an artifact leaves its page behind, and takes a file along that the user opened", async (t) => {
  for (const [item, stays] of [
    [{ ...page, generated: true }, false],
    [page, true],
  ]) {
    const { viewer } = await connect(t);
    const display = displayFor(t);
    display.attach({ kind: "live", connection: viewer, driver: "Rex", key: item.key, item }, undefined);
    assert.deepEqual([display.state, viewer.live], stays ? ["shown", true] : ["closed", false]);
  }
});

test("a reload with no successor closes the retained connection after its grace period", async (t) => {
  const { viewer } = await connect(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  handoff(scope, { kind: "live", connection: viewer, key: "clicked", driver: "Rex" });
  t.mock.timers.tick(14999);
  assert.equal(viewer.live, true);
  t.mock.timers.tick(1);
  assert.equal(viewer.live, false);
  assert.equal(resume(scope), undefined);
});

function displayFor(t, { open = "side", driver = "Rex", notice = assert.fail, keep, screen } = {}) {
  const scope = sessionScope(tempDir(t), {
    ui: { theme: dark, notify: notice },
    settings: { "artifacts.open": open },
    screen: screen && { terminal: { columns: screen.columns }, getFocusedComponent: () => screen.keyboard },
  });
  const display = new RemoteDisplay({ scope, driver, chat: { notice }, keep });
  t.after(() => display.dispose());
  return display;
}
const viewOf = (start) => ({ start, index: () => 0, count: () => 1 });
const heard = (received) =>
  received
    .filter(({ type }) => ["show", "present", "warm", "visibility"].includes(type))
    .map((message) => (message.type === "visibility" ? message.shown : message.type));

/** A pane whose program takes its time to start: `arrive` lets it connect, and then it answers what it is asked. */
function slowPane(t) {
  const [started, gate] = [Promise.withResolvers(), Promise.withResolvers()];
  const f = { received: [], moves: [], closed: 0, started: started.promise, arrive: gate.resolve };
  const move = (what) => async (tell) => {
    f.moves.push(what);
    tell();
  };
  const open = Connection.open;
  t.mock.method(Connection, "open", () =>
    open(launch, async (_, path) => {
      const program = {
        focus: async () => {},
        screens: { hide: move("hide"), show: move("show"), withdraw() {} },
        close: async () => f.closed++,
      };
      started.resolve();
      await gate.promise;
      const peer = createConnection(path);
      peer.on("error", () => {});
      receive(peer, toViewer, (message) => {
        f.received.push(message);
        if (message.type === "quit") peer.end();
        if (message.type === "present")
          send(peer, { type: "report", id: message.id, report: { place: "waiting", kept: false, problems: [] } });
      });
      send(peer, { type: "ready" });
      return program;
    }),
  );
  return f;
}

test("aborting a partial tool call cancels its pending split, not just its title", async (t) => {
  const display = displayFor(t);
  const pane = slowPane(t);
  const opening = display.warm(true);
  assert.equal(display.state, "shown");
  await pane.started;
  display.cancelWarm();
  await opening;
  assert.equal(display.state, "closed");
  pane.arrive();
  await until(() => pane.closed === 1, "a split that arrives later is closed again");
  assert.deepEqual(heard(pane.received), []);
});

for (const what of ["show", "present"])
  test(`the shortcut while the first page opens (${what}) puts it away, and the next press brings back the same`, async (t) => {
    const display = displayFor(t);
    const pane = slowPane(t);
    const opening = display[what](viewOf(page), false);
    assert.equal(display.state, "shown");
    const hidden = display.setVisible(false, true);
    assert.equal(display.state, "away", "the press counts at once");
    pane.arrive();
    await Promise.all([opening, hidden]);
    await until(() => heard(pane.received).length === 2, "the file and then its rest");
    assert.deepEqual(heard(pane.received), [what, false]);
    assert.deepEqual(pane.moves, ["hide"]);
    await display.setVisible(true, true);
    await until(() => heard(pane.received).length === 3, "it is back");
    assert.deepEqual(heard(pane.received), [what, false, true]);
    assert.equal(display.state, "shown");
  });

test("two presses while a file still opens leave it on show", async (t) => {
  const display = displayFor(t);
  const pane = slowPane(t);
  const opening = display.show(viewOf(page), false);
  const presses = [display.setVisible(false, true), display.setVisible(true, true)];
  assert.equal(display.state, "shown");
  pane.arrive();
  await Promise.all([opening, ...presses]);
  assert.deepEqual(pane.moves, [], "nothing goes and comes for that");
  await until(() => heard(pane.received).length, "the file");
  assert.deepEqual(heard(pane.received), ["show"]);
});

test("a session that ends while a file still opens says nothing, and closes the pane when it comes", async (t) => {
  const display = displayFor(t);
  const pane = slowPane(t);
  const opening = display.show(viewOf(page), false);
  await pane.started;
  const ended = display.dispose();
  pane.arrive();
  await Promise.all([opening, ended]);
  await until(() => pane.closed === 1, "the pane is closed");
  assert.deepEqual(heard(pane.received), []);
});

test("a second press while the pane is on its way restores it, without resending the page; of three the last one counts", async (t) => {
  const { viewer, received, program, moves } = await connect(t);
  const gone = Promise.withResolvers();
  program.screens.hide = async (tell) => {
    moves.push("hide");
    await gone.promise;
    tell();
  };
  t.mock.method(Connection, "open", () => viewer);
  const display = displayFor(t);
  await display.show(viewOf(page), false);
  const hidden = display.setVisible(false, true);
  assert.equal(display.state, "away");
  await display.warm(true);
  const restored = display.setVisible(true, true);
  assert.equal(display.state, "shown");
  gone.resolve();
  await Promise.all([hidden, restored]);
  assert.deepEqual(moves, ["hide", "show"]);
  await until(() => heard(received).length === 3, "the page is back");
  assert.deepEqual(heard(received), ["show", false, true]);
  await Promise.all([false, true, false].map((shown) => display.setVisible(shown, true)));
  assert.equal(display.state, "away");
  assert.deepEqual(moves, ["hide", "show", "hide"], "it does not come back in between");

  const focuses = [];
  program.screens.show = async (tell, focus) => {
    focuses.push(focus);
    tell();
  };
  await Promise.all([viewer.setVisible(true, true), viewer.setVisible(false, true), viewer.setVisible(true, false)]);
  assert.deepEqual(focuses, [false], "a later request to leave focus in the chat wins");
  await viewer.setVisible(false, false);
  const destinations = [];
  program.screens.move = async (...args) => destinations.push(args);
  await Promise.all([viewer.move("dock", true), viewer.move("Rex", false)]);
  assert.deepEqual(destinations, [["Rex", true, false]], "only the last destination, without taking the keyboard");
});

test("another file brings a hidden viewer back with that file on it, and a command the keyboard once it is there", async (t) => {
  const { viewer, received, program, moves } = await connect(t);
  t.mock.method(Connection, "open", () => viewer);
  const scope = sessionScope(tempDir(t), { ui: { theme: dark, getEditorText: () => "" } });
  const gallery = await viewerFor(scope, { place: { place: "pane", driver: "Rex" }, measure() {}, quote: assert.fail });
  t.after(() => gallery.dispose());
  await gallery.openItems([page], { by: "click" });
  await gallery.toggle();
  assert.equal(gallery.state, "away");
  const other = { ...page, key: "b", path: "/b.html" };
  await gallery.openItems([other], { by: "click" });
  assert.equal(gallery.state, "shown");
  await until(() => heard(received).length === 4, "the second file");
  assert.deepEqual(moves, ["hide", "show"]);
  assert.deepEqual(heard(received), ["show", false, "show", true], "the file is on it before it is seen");
  assert.equal(received.findLast(({ type }) => type === "show").item.path, "/b.html");
  await gallery.toggle();
  const { show } = program.screens;
  program.screens.show = async (tell) => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    await show(tell);
  };
  await gallery.openItems([page], { by: "key" });
  assert.deepEqual(moves, ["hide", "show", "hide", "show", "viewer"]);
});

test("a move the terminal refuses loses nothing: the viewer stays where it is, says so, and the next press tries again", async (t) => {
  const notices = [];
  const { viewer, received, program, moves } = await connect(t);
  t.mock.method(Connection, "open", () => viewer);
  const display = displayFor(t, { notice: (text) => notices.push(text) });
  await display.show(viewOf(page), false);
  for (const [what, shown, before, said] of [
    ["hide", false, "shown", /could not hide/],
    ["show", true, "away", /could not bring the viewer back/],
  ]) {
    const move = program.screens[what];
    program.screens[what] = async () => {
      throw new Error("no");
    };
    await display.setVisible(shown, true);
    assert.equal(display.state, before);
    assert.match(notices.pop(), said);
    program.screens[what] = move;
    await display.setVisible(shown, true);
    assert.notEqual(display.state, before);
  }
  assert.deepEqual(moves, ["hide", "show"]);
  assert.equal(program.close.mock.callCount(), 0);
  await until(() => heard(received).at(-1) === true, "the page is on show again");
  assert.deepEqual(notices, []);
});

test("a viewer is forgotten with the press that hides it, not once its pane has gone, and remembered again if it stays", async (t) => {
  const { viewer, program } = await connect(t);
  t.mock.method(Connection, "open", () => viewer);
  const stand = { place: "pane", side: "right", share: 0.5, block: "block:1" };
  const closing = Promise.withResolvers();
  Object.assign(program.screens, { stand, hide: () => closing.promise });
  let kept;
  const display = displayFor(t, { notice() {}, keep: (shown) => (kept = shown?.stand) });
  await display.show(viewOf(page), false);
  assert.deepEqual(kept, stand);
  void display.setVisible(false, true);
  assert.equal(kept, undefined, "whoever quits now has hidden it");
  void display.setVisible(true, true);
  assert.deepEqual(kept, stand, "the next press takes that back");
  const hidden = display.setVisible(false, true);
  assert.equal(kept, undefined);
  closing.reject(new Error("The terminal does not answer."));
  await hidden;
  assert.deepEqual(kept, stand, "it is still there");
});

test("only a sustained loss of space parks the viewer, and only that hide comes back on its own", async (t) => {
  const { viewer, program, moves } = await connect(t);
  const screens = program.screens;
  screens.beside = true;
  screens.room = 50;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  viewer.reconcile();
  t.mock.timers.tick(900);
  screens.room = 160;
  viewer.reconcile();
  t.mock.timers.tick(100);
  assert.deepEqual(moves, []);
  screens.room = 50;
  viewer.reconcile();
  t.mock.timers.tick(1000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(moves, ["hide"]);
  screens.room = 160;
  viewer.reconcile();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(moves, ["hide", "show"]);
  await viewer.setVisible(false, true);
  viewer.reconcile();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(moves, ["hide", "show", "hide"]);
});

test("a terminal without detaching can hide a page without closing the viewer", async (t) => {
  const { viewer, program } = await connect(t);
  t.mock.method(Connection, "open", () => viewer);
  const display = displayFor(t, { driver: "WezTerm" });
  await display.show(viewOf(page), false);
  await display.setVisible(false, true);
  assert.equal(display.state, "away");
  assert.equal(program.close.mock.callCount(), 0);
  await display.setVisible(true, true);
  assert.equal(display.state, "shown");
});

test("showing a page leads a concurrent report through the same opening, with no picture preparation in between", async (t) => {
  const { peer, viewer, received } = await connect(t);
  const display = displayFor(t, { open: "off" });
  t.mock.method(Connection, "open", () => viewer);
  const view = { start: page, index: () => 0, count: () => 1 };
  const show = display.show(view, false);
  const report = display.present(view, false);
  const sent = await until(() => received.find((m) => m.type === "present"), "the report arrived");
  send(peer, { type: "report", id: sent.id, report: { place: "side", kept: false, problems: [], text: "Done" } });
  await Promise.all([show, report]);
  assert.deepEqual(
    received.filter((m) => m.item).map((m) => m.type),
    ["show", "present"],
  );
});

test("a report-only process retires before the report returns", async (t) => {
  const { peer, viewer, received, program } = await connect(t);
  const display = displayFor(t, { open: "off" });
  t.mock.method(Connection, "open", (options) => {
    assert.equal(options.driver, "hidden");
    return viewer;
  });
  const answer = display.present({ start: page, index: () => 0, count: () => 1 }, false);
  const sent = await until(() => received.find((entry) => entry.type === "present"), "the report began");
  send(peer, { type: "report", id: sent.id, report: { place: "waiting", kept: false, problems: [], text: "Done" } });
  assert.equal((await answer).text, "Done");
  assert.equal(viewer.live, false);
  assert.equal(program.close.mock.callCount(), 1);
});

test("a page opens by itself beside the chat, never over it, nor over a question when it may take the whole screen", async (t) => {
  const field = { getText: () => "" };
  for (const [open, columns, keyboard, driver] of [
    ["side", 160, field, "dock"],
    ["side", 45, field, "hidden"],
    ["full", 45, field, "dock"],
    ["full", 160, { title: "Delete 3 files?" }, "hidden"],
  ]) {
    const display = displayFor(t, { open, driver: "dock", screen: { columns, keyboard } });
    const opened = t.mock.method(Connection, "open", () => {
      throw new Error("enough");
    });
    await display.present(viewOf(page), false);
    assert.equal(opened.mock.calls.at(-1).arguments[0].driver, driver, `${open} in ${columns} columns`);
    opened.mock.restore();
  }
});

test("a hidden artifact that a branch no longer holds cannot come back on the shortcut", async (t) => {
  const { viewer } = await connect(t);
  t.mock.method(Connection, "open", () => viewer);
  const display = displayFor(t);
  let available = true;
  await display.show(
    { start: { ...page, generated: true }, index: () => (available ? 0 : -1), count: () => Number(available) },
    false,
  );
  await display.setVisible(false, false);
  assert.equal(display.state, "away");
  available = false;
  display.reconcile();
  assert.equal(display.state, "closed");
});

test("a growing or rebranched session updates the position without retransmitting the displayed item", async (t) => {
  const { viewer, received } = await connect(t);
  t.mock.method(Connection, "open", () => viewer);
  let count = 1;
  let index = 0;
  const scope = sessionScope(tempDir(t), { ui: { theme: dark } });
  scope.ctx.sessionManager.getLeafId = () => "branch-" + index;
  const display = new RemoteDisplay({ scope, driver: "Rex", chat: { notice: assert.fail } });
  t.after(() => display.dispose());
  await display.show({ start: page, index: () => index, count: () => count }, false);
  count = 3;
  display.reconcile();
  await until(() => received.some((message) => message.type === "position"), "the new gallery position");
  assert.equal(received.at(-1).count, 3);
  index = 2;
  display.reconcile();
  await until(() => received.at(-1)?.index === 2, "the same count, but a different position in another branch");
  assert.equal(received.filter((message) => message.item).length, 1);
});
