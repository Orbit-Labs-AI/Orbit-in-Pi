import assert from "node:assert/strict";
import { realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { stripVTControlCharacters as strip } from "node:util";
import { setEnv, tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { until as waitFor } from "../../../../scripts/pi/testkit/wait.mjs";
import { Panel } from "../../src/pane/dock.ts";
import { Outbox } from "../../src/viewer/outbox.ts";
import { SessionViewer } from "../../src/viewer/session-viewer.ts";
import { TerminalDisplay } from "../../src/viewer/terminal-display.ts";
import { tui } from "../support/host.mjs";
import { sessionScope } from "../support/scope.mjs";
import { capabilities, dark, regularMode, settle, Terminal } from "../support/viewer.mjs";
import { jpeg, noisePng } from "../support/visual-fixtures.mjs";

const PICTURE = noisePng(40, 30).toString("base64");
const result = (id, toolName, content, details) => ({
  type: "message",
  id,
  message: { role: "toolResult", toolCallId: id, toolName, content, details },
});
const image = (data, mimeType = "image/png") => ({ type: "image", data, mimeType });

/** The viewer of a session with these entries, in Pi's fullscreen TUI, with everything outside it recorded. */
function fixture(
  t,
  {
    entries = [],
    draft = "",
    protocol = "kitty",
    placeholders = true,
    showImages = true,
    columns = 160,
    rows = 40,
    mode = "fullscreen",
    autoOpen = "side",
  } = {},
) {
  capabilities(t, protocol);
  const directory = tempDir(t);
  const terminal = Object.assign(new Terminal(), { columns, rows });
  let screen =
    mode === "fullscreen"
      ? new tui.TuiAltScreen(terminal, false, directory)
      : new tui.TuiMainScreen(terminal, false, directory);
  if (mode === "fullscreen")
    screen.setLayoutRoot(new tui.VStack([new tui.ScrollView(new tui.Text("chat", 0, 0), { primary: true })]));
  screen.start();
  const log = [],
    branch = [...entries];
  const ui = {
    theme: dark,
    getEditorText: () => draft,
    notify: (message) => log.push(["notify", message]),
    custom: (factory) =>
      new Promise((resolve) => {
        let handle;
        handle = screen.showOverlay(
          factory(screen, dark, {}, () => {
            handle?.hide();
            resolve();
          }),
          { width: "100%", maxHeight: "100%" },
        );
      }),
  };
  const scope = sessionScope(directory, {
    screen,
    ui,
    context: {
      sessionManager: {
        getBranch: () => branch,
        getLeafId: () => branch.at(-1)?.id ?? null,
        getEntry: (id) => branch.find((item) => item.id === id),
      },
    },
    settings: {
      "keys.viewer": "ctrl+shift+v",
      "render.placeholders": placeholders ? "on" : "off",
      "render.browser": "/nonexistent-rich-browser",
      "artifacts.open": autoOpen,
    },
    api: {
      getSettings: () => ({ terminal: { showImages } }),
      exec: async (_cmd, args) => {
        log.push(["file", args.at(-1)]);
        return { code: 0 };
      },
    },
  });
  const viewer = new SessionViewer(
    scope,
    (chat) => new TerminalDisplay(scope, chat, () => terminal.write("\x1b[16t"), new Panel(scope)),
  );
  t.after(async () => {
    await viewer.dispose();
    screen.stop();
  });
  const view = () => {
    screen.renderNow();
    return screen.mode === "fullscreen"
      ? screen.getScreenLines().map(strip)
      : terminal.writes.join("").split("\r\n").map(strip);
  };
  const until = (pattern) =>
    waitFor(
      () => pattern.test(view().join("\n")),
      () => String(pattern) + " in " + view().join("\n"),
    );
  const leaveFullscreen = () => {
    scope.surface.screen = screen = regularMode(screen, directory);
    terminal.writes.length = 0;
  };
  return { directory, terminal, viewer, branch, manager: scope.ctx.sessionManager, log, view, until, leaveFullscreen };
}

test("a queued artifact message cannot cross a session change", async (t) => {
  const sent = [];
  const scope = sessionScope(tempDir(t), { api: { sendUserMessage: (text) => sent.push(text) } });
  const outbox = new Outbox(scope, () => {});
  outbox.send("selected", "Board");
  scope.end();
  await settle();
  assert.deepEqual(sent, []);
});

const SESSION = [
  result("a", "read", [{ type: "text", text: "Read image file plan.png [image/png]" }, image(PICTURE)]),
  result("b", "read", [
    { type: "text", text: "Read image file photo.jpg [image/jpeg]" },
    image(jpeg().toString("base64"), "image/jpeg"),
  ]),
];

test("the shortcut opens the latest picture, then hides and restores the selected picture", async (t) => {
  const f = fixture(t, { entries: SESSION });
  f.terminal.writes.length = 0;
  f.viewer.toggle();
  await settle();
  await settle();
  assert.match(f.view()[0], /^ photo\.jpg .*‹ {2}2\/2 {2}›/);
  await f.until(/×\d+ · photo\.jpg/);
  f.terminal.input("\x1b[D");
  await settle();
  assert.match(f.view()[0], /^ plan\.png .*1\/2/);
  assert.match(f.view().at(-1), /40×30 · plan\.png/);
  f.branch.push(result("c", "codemode", [image(PICTURE)]));
  assert.match(f.view()[0], /1\/3/, "the session went on meanwhile");
  assert.equal(
    f.terminal.writes.filter((text) => text === "\x1b[16t").length,
    1,
    "the terminal is asked for its cell size when the viewer opens",
  );
  f.terminal.input("\x1b[118;6u");
  assert.equal(f.view()[0].trimEnd(), "chat");
  f.viewer.toggle();
  assert.match(f.view()[0], /^ plan\.png .*1\/3/, "the selection comes back, not the new last picture");
});

test("switching from a small screenshot to a multi-part one leaves the new picture visible", async (t) => {
  setEnv(t, { SSH_CONNECTION: undefined, SSH_TTY: undefined, SSH_CLIENT: undefined });
  const large = noisePng(260, 220).toString("base64");
  const entries = [large, PICTURE].map((data, i) => result(String(i), "read", [image(data)]));
  const f = fixture(t, { entries });
  f.viewer.toggle();
  await f.until(/40×30/);
  f.terminal.writes.length = 0;
  f.terminal.input("\x1b[D");
  await waitFor(() => {
    f.view();
    return f.terminal.writes.some((text) => text.includes("a=p,"));
  }, "the first picture is placed");
  const commands = [...f.terminal.writes.join("").matchAll(/\x1b_G([^;\x1b]+)(?:;([^\x1b]*))?\x1b\\/g)];
  const start = commands.findIndex(([, controls]) => controls.startsWith("a=t,"));
  assert.notEqual(start, -1);
  assert.match(commands[start][1], /,m=1$/);
  const id = commands[start][1].match(/,i=(\d+)/)[1];
  const chunks = [commands[start][2]];
  for (let i = start + 1; commands[i - 1][1].includes("m=1"); i++) {
    assert.match(commands[i][1], /^m=/, "no other graphics command interrupts a chunked upload");
    chunks.push(commands[i][2]);
  }
  assert.ok(chunks.join("") === large, "the terminal received the complete PNG");
  assert.ok(commands.some(([, controls]) => controls.startsWith("a=p,") && controls.includes(",i=" + id + ",")));
  f.terminal.input("\x1b[C");
  await f.until(/40×30/);
});

test("once Pi has left fullscreen mode, the panel that was beside the chat counts as closed", async (t) => {
  const f = fixture(t);
  f.branch.push({
    type: "message",
    id: "d",
    message: { role: "assistant", content: [{ type: "text", text: "```mermaid\ngraph TD; A-->B\n```" }] },
  });
  f.viewer.toggle();
  f.terminal.input("f");
  assert.match(f.view()[0], /│ Mermaid /);
  f.leaveFullscreen();
  await settle();
  assert.doesNotMatch(f.view().join("\n"), /Mermaid/);
  f.viewer.toggle();
  assert.match(f.view().join("\n"), /Mermaid .*Close/, "one press of the shortcut shows it again");
});

test("a draft with pictures of its own is shown first", async (t) => {
  const f = fixture(t, { entries: SESSION, draft: "Look at ![shot](shot.png)" });
  writeFileSync(join(f.directory, "shot.png"), Buffer.from(PICTURE, "base64"));
  f.viewer.toggle();
  assert.match(f.view()[0], /^ Image · shot/);
  await f.until(/40×30/);
});

test("a picture outside the working directory is read only after the user says so", async (t) => {
  const f = fixture(t);
  const outside = join(realpathSync(tmpdir()), `rich-outside-${process.pid}.png`);
  writeFileSync(outside, Buffer.from(PICTURE, "base64"));
  t.after(() => rmSync(outside, { force: true }));
  f.viewer.openMarkdown(`![x](${outside})`);
  await f.until(/outside the working directory:/);
  assert.match(f.view()[0], /Show it/);
  f.terminal.input("s");
  await f.until(/40×30/);
});

test("a narrow viewer shows the end of a long path before it can read a picture from outside", async (t) => {
  const f = fixture(t, { columns: 32, rows: 10 });
  const name = `${"archive-".repeat(28)}${process.pid}-tail.png`;
  const outside = join(realpathSync(tmpdir()), name);
  writeFileSync(outside, Buffer.from(PICTURE, "base64"));
  t.after(() => rmSync(outside, { force: true }));
  f.viewer.openMarkdown(`![x](${outside})`);
  await f.until(/outside the/);
  f.terminal.input("s");
  await f.until(/Enter read on/);
  f.terminal.input("y");
  assert.doesNotMatch(f.view().join("\n"), /40×30/);
  for (let page = 0; !f.view().at(-1).includes("Enter show it"); page++) {
    assert.ok(page < 10, f.view().join("\n"));
    f.terminal.input("\r");
  }
  assert.match(f.view().join("").replaceAll(/\s/g, ""), /-tail\.png/);
  f.terminal.input("\r");
  await f.until(/40×30/);
});

test("a click opens the picture in its place in the session, or alone when the session does not hold it", async (t) => {
  const f = fixture(t, { entries: SESSION });
  f.viewer.openPicture(PICTURE, "image/png");
  assert.match(f.view()[0], /plan\.png .*1\/2/);
  f.terminal.input("q");
  f.viewer.openPicture("unknown", "image/png");
  assert.match(f.view()[0], /^ Picture /);
  assert.doesNotMatch(f.view()[0], /\d\/\d/);
  const hidden = fixture(t, { entries: SESSION, showImages: false });
  hidden.viewer.openPicture(PICTURE, "image/png");
  assert.equal(hidden.view()[0].trim(), "chat");
});

test("a file that is no picture is described and opens in its own application", async (t) => {
  const f = fixture(t);
  const file = join(f.directory, "archive.rar");
  writeFileSync(file, "data");
  await f.viewer.openFile(file);
  assert.match(f.view().join("\n"), /This kind of file has no preview/);
  // A plain click leaves the keyboard in the chat. Use the viewer's Open button.
  const x = f.view()[0].indexOf("Open");
  assert.ok(x > 0);
  for (const end of ["M", "m"]) f.terminal.input(`\x1b[<0;${x + 1};1${end}`);
  await waitFor(() => f.log.length, "the system opener");
  assert.deepEqual(f.log, [["file", file]]);
});

test("a picture whose file is gone opens as a copy that goes with the session", async (t) => {
  const f = fixture(t, { entries: SESSION });
  f.viewer.openPicture(PICTURE, "image/png");
  f.terminal.input("o");
  await waitFor(() => f.log.length, "the system opener");
  const [[name, copy]] = f.log;
  assert.equal(name, "file");
  assert.match(copy, /pi-rich-preview-.*1-picture\.png$/);
  await f.viewer.dispose();
  assert.throws(() => realpathSync(copy));
});

test("an empty session and hidden pictures are explained instead of opening nothing", (t) => {
  const empty = fixture(t);
  empty.viewer.toggle();
  assert.match(empty.log[0][1], /Nothing to view yet/);
  const hidden = fixture(t, { entries: SESSION, showImages: false });
  hidden.viewer.toggle();
  assert.match(hidden.log[0][1], /Show images/);
});

test("without Chrome an artifact says so, to the user and to the model, and still opens in the browser", async (t) => {
  const f = fixture(t);
  const file = join(f.directory, "board.html");
  writeFileSync(file, "<!doctype html><p>x");
  const report = await f.viewer.present({ file, title: "Board" }, { picture: true });
  assert.match(report.place.unavailable, /needs an installed Chrome or Chromium/);
  assert.equal(report.picture, undefined);
  await f.until(/Pages and documents need an installed Chrome or Chromium/);
  const line = f.view()[0],
    at = line.indexOf("Browser");
  f.terminal.input(`\x1b[<0;${at + 1};1M`);
  f.terminal.input(`\x1b[<0;${at + 1};1m`);
  await waitFor(() => f.log.length, "the system opener");
  assert.deepEqual(f.log, [["file", file]]);
});

test("a terminal without placeholder cells never opens a page by itself", async (t) => {
  const f = fixture(t, { placeholders: false });
  const file = join(f.directory, "board.html");
  writeFileSync(file, "<p>x");
  await f.viewer.present({ file, title: "Board" }, { picture: false });
  assert.equal(f.view()[0].trimEnd(), "chat");
  f.viewer.openSession();
  assert.match(f.view().join("\n"), /This terminal cannot show pages/);
});

test("painting an unchanged gallery does not repeatedly traverse the session branch", async (t) => {
  const f = fixture(t, { entries: SESSION });
  const reads = t.mock.method(f.manager, "getBranch");
  f.viewer.toggle();
  await f.until(/photo\.jpg/);
  reads.mock.resetCalls();
  for (let i = 0; i < 10; i++) f.view();
  assert.ok(reads.mock.callCount() <= 1, `${reads.mock.callCount()} walks in ten frames`);
  f.branch.push(result("latest", "read", [image(PICTURE)]));
  assert.match(f.view()[0], /2\/3/);
});

test("consecutive clicks on unrelated images outside the session replace the visible pixels", async (t) => {
  const f = fixture(t);
  f.viewer.openPicture(PICTURE, "image/png");
  await f.until(/40×30/);
  f.viewer.openPicture(noisePng(48, 36).toString("base64"), "image/png");
  await f.until(/48×36/);
});

test("while a page waits, the shortcut shows it wherever it is pressed, and closes nothing the user is busy in", async (t) => {
  const scope = sessionScope(tempDir(t), { ui: { theme: dark, getEditorText: () => "" } });
  const shown = [];
  let chat;
  const display = {
    state: "shown",
    show: (view) => shown.push(view.start.title),
    present: async () => ({ place: "waiting", kept: false, problems: [] }),
    setVisible: (visible) => shown.push(visible ? "shown" : "hidden"),
    notice() {},
  };
  const viewer = new SessionViewer(scope, (link) => {
    chat = link;
    return display;
  });
  const make = (title) => viewer.present({ file: `/${title}.html`, title, generated: true }, { picture: false });
  await make("Second");
  viewer.toggle();
  viewer.toggle();
  assert.deepEqual(shown, ["Second", "hidden"], "first the page that waits, then the shortcut hides the viewer");
  await make("Third");
  chat.toggle();
  assert.equal(shown.at(-1), "Third", "a key pressed in the viewer means the same");
  await make("Fourth");
  viewer.gallery("page:/Fourth.html").select(0, () => {});
  viewer.toggle();
  assert.equal(shown.at(-1), "hidden", "the user has seen it already");
});

test("a reused attachment number does not open a file named only in the transcript", async (t) => {
  const dir = tempDir(t);
  const saved = join(dir, "left.md");
  const other = join(dir, "right.md");
  writeFileSync(saved, "Left");
  writeFileSync(other, "Right");
  const content = "Look at [File #1]\n\n[File #1: " + other + "]";
  const branch = [{ type: "message", id: "prompt", message: { role: "user", content } }];
  const scope = sessionScope(dir, { context: { sessionManager: { getBranch: () => branch } } });
  const opened = [];
  const viewer = new SessionViewer(scope, () => ({ show: (view) => opened.push(view.start.path) }));
  const left = { key: "[File #1]", path: saved, title: "Left", stand: { place: "dock" } };
  assert.equal(viewer.gallery(left.key).start.path, other);
  await viewer.reopen(left);
  assert.deepEqual(opened, [saved]);
  assert.equal(await viewer.reopen({ ...left, path: undefined }), false);
});

test("a page belongs to its branch: another one neither opens it nor lets it wait", async (t) => {
  const branch = [{ type: "message", id: "question", message: { role: "user", content: "Compare." } }];
  const sessionManager = { getBranch: () => branch, getLeafId: () => branch.at(-1).id };
  const said = [];
  const ui = { theme: dark, getEditorText: () => "", notify: (message) => said.push(message.split(":")[0]) };
  const scope = sessionScope(tempDir(t), { ui, context: { sessionManager } });
  const display = {
    state: "closed",
    show: (view) => said.push(view.start.title),
    present: async () => ({ place: display.state === "closed" ? "side" : "waiting", kept: false, problems: [] }),
    setVisible: (visible) => said.push(visible ? "shown" : "hidden"),
    notice() {},
  };
  const viewer = new SessionViewer(scope, () => display);
  const page = (title) => ({ title, path: `/${title}.html`, generated: true });
  const present = (title) => viewer.present({ ...page(title), file: page(title).path }, { picture: false });
  const ends = (title, details) => branch.push(result(title, "artifact", [], details));
  const opens = async () => {
    await viewer.openSession();
    return said.splice(0).join();
  };

  await present("Plans");
  assert.equal(await opens(), "Plans", "before the session has the result");
  ends("Plans", page("Plans"));
  assert.equal(await opens(), "Plans");
  const [plans] = branch.splice(1);
  assert.equal(await opens(), "Nothing to view yet", "after /tree to before it");
  await present("Stopped");
  assert.equal(await opens(), "Stopped");
  ends("Stopped");
  assert.equal(await opens(), "Nothing to view yet", "a call that failed leaves no page");

  display.state = "shown";
  await present("Waits");
  ends("Waits", page("Waits"));
  const other = branch.splice(1, 2, plans);
  await viewer.toggle();
  assert.equal(said.splice(0).join(), "hidden", "the shortcut means the viewer, not a page of the branch left behind");
  branch.splice(1, 1, ...other);
  await viewer.toggle();
  assert.equal(said.join(), "Waits", "back there it still waits");
});

test("the artifact entry opens its own page, never the draft or the picture already on show", async (t) => {
  const scope = sessionScope(tempDir(t), { ui: { theme: dark, getEditorText: () => "![draft](file:///draft.png)" } });
  const actions = [];
  const display = {
    state: "closed",
    show(view, focus) {
      this.key = view.start.key;
      this.state = "shown";
      actions.push([this.key, focus]);
    },
    present: async () => ({ place: "waiting", kept: false, problems: [] }),
    setVisible(visible, focus) {
      this.state = visible ? "shown" : "away";
      actions.push([this.state, focus]);
    },
  };
  const viewer = new SessionViewer(scope, () => display);
  await viewer.present({ file: "/plans.html", title: "Plans", generated: true }, { picture: false });
  const key = "page:/plans.html";
  await viewer.openArtifact(key);
  assert.deepEqual(actions.pop(), [key, false]);
  await viewer.openArtifact(key);
  assert.deepEqual(actions.pop(), ["away", false]);
  await viewer.openArtifact(key);
  assert.deepEqual(actions.pop(), ["shown", false]);
  assert.equal(actions.length, 0, "an open page is not loaded twice");
  display.key = "a picture";
  await viewer.openArtifact(key);
  assert.deepEqual(actions.pop(), [key, false]);
  viewer.branchChanged();
  assert.equal(viewer.gallery(key), undefined, "the page of an earlier branch is no longer offered");
});

test("a viewer that was put away never takes the keyboard from a prompt somebody is writing", async (t) => {
  let draft = "";
  const scope = sessionScope(tempDir(t), { ui: { theme: dark, getEditorText: () => draft } });
  let calls = [];
  const display = {
    state: "away",
    /** `back` gives the keyboard to whoever had it, `take` to the viewer. */
    setVisible: (_shown, keyboard) => keyboard && calls.push("back"),
    show: (_view, focus) => focus && calls.push("take"),
    present: async () => ({ place: "waiting", kept: false, problems: [] }),
    notice() {},
  };
  const viewer = new SessionViewer(scope, () => display);
  const item = { kind: "page", key: "a", title: "A", path: "/a.html", pictures: [] };
  const ways = {
    shortcut: () => viewer.toggle(),
    async waiting() {
      await viewer.present({ file: "/b.html", title: "B", generated: true }, { picture: false });
      viewer.toggle();
    },
    command: () => viewer.openItems([item], { by: "key" }),
    click: () => viewer.openItems([item], { by: "click" }),
  };
  const all = async () => {
    const said = {};
    for (const [name, way] of Object.entries(ways)) {
      calls = [];
      await way();
      said[name] = calls.at(-1);
    }
    return said;
  };
  assert.deepEqual(await all(), { shortcut: "back", waiting: "back", command: "take", click: undefined });
  draft = "Why is";
  assert.deepEqual(await all(), { shortcut: undefined, waiting: undefined, command: undefined, click: undefined });
});

test("a terminal that cannot send Ctrl+Shift with a letter is never told to use it", (t) => {
  setEnv(t, { TERM_PROGRAM: "Apple_Terminal" });
  const settings = { "keys.viewer": "ctrl+shift+v", "keys.reply": "ctrl+alt+r", "keys.aside": "" };
  const scope = sessionScope(tempDir(t), { settings });
  assert.deepEqual([scope.shortcut("keys.viewer"), scope.shortcut("keys.aside")], ["", ""]);
  assert.match(scope.shortcut("keys.reply"), /R$/);
  process.env.TERM_PROGRAM = "ghostty";
  assert.match(scope.shortcut("keys.viewer"), /V$/);
});
