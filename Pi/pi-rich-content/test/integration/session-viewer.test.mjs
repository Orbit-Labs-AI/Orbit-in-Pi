import assert from "node:assert/strict";
import { realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { stripVTControlCharacters as strip } from "node:util";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { until as waitFor } from "../../../../scripts/pi/testkit/wait.mjs";
import { Outbox } from "../../src/viewer/outbox.ts";
import { SessionViewer } from "../../src/viewer/session-viewer.ts";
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
    mode = "fullscreen",
    autoOpen = "side",
  } = {},
) {
  capabilities(t, protocol);
  const directory = tempDir(t);
  const terminal = Object.assign(new Terminal(), { columns: 160, rows: 40 });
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
  if (!showImages) writeFileSync(join(directory, "settings.json"), JSON.stringify({ terminal: { showImages: false } }));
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
      exec: async (_cmd, args) => {
        log.push(["file", args.at(-1)]);
        return { code: 0 };
      },
    },
  });
  const viewer = new SessionViewer(scope, { measure: () => terminal.write("\x1b[16t") });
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
  outbox.send({ file: "board.html", title: "Board" }, "selected");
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

test("the shortcut opens the session's latest picture over the screen, moves through the others and closes again", async (t) => {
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
  const file = join(f.directory, "archive.zip");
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
