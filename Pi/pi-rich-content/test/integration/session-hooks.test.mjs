import assert from "node:assert/strict";
import { existsSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { isProxy } from "node:util/types";
import { recordingPi, recordingContext } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { setEnv, tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { AnswerCommands } from "../../src/answers/answer-commands.ts";
import { RichSession } from "../../src/app/session.ts";
import richContent from "../../src/extension.ts";
import { TemporaryFiles } from "../../src/files/temporary.ts";
import { hearLinkClicks } from "../../src/host/link-clicks.ts";
import { patchMethods } from "../../src/host/patch.ts";
import { SettingsStore } from "../../src/kit/settings/store.ts";
import { RemoteDisplay } from "../../src/pane/remote.ts";
import { createSettings } from "../../src/settings.ts";
import { Outbox } from "../../src/viewer/outbox.ts";
import { sdk, sdkFile, tui } from "../support/host.mjs";
import { sessionScope } from "../support/scope.mjs";
import { dark, Terminal } from "../support/viewer.mjs";

const { createInteractiveTuiReference } = await import(sdkFile("modes/interactive/tui-renderer.js").href);

test("a render hook calls Pi once per row without dispatch through a proxy", () => {
  let calls = 0,
    traps = 0;
  const target = {
    prefix: "row",
    render(n) {
      calls++;
      return this.prefix + n;
    },
  };
  const patch = patchMethods(target, { owner: "test-rows" }, (native) => ({
    render(n) {
      if (isProxy(native)) traps++;
      return native.render.call(this, n) + "!";
    },
  }));
  for (let n = 0; n < 500; n++) assert.equal(target.render(n), "row" + n + "!");
  patch.undo();
  assert.equal(target.render(500), "row500");
  assert.equal(calls, 501);
  assert.equal(traps, 0);
});

test("a second undo of an older patch cannot release the current owner's methods", () => {
  const target = { render: () => "native" };
  const install = (label) => patchMethods(target, { owner: "test-render" }, () => ({ render: () => label }));
  const a = install("A");
  a.undo();
  const b = install("B");
  a.undo();
  assert.equal(install("C"), undefined);
  assert.equal(target.render(), "B");
  b.undo();
  assert.equal(target.render(), "native");
});

test("Pi's stable proxy follows replacement screens, respects Command and releases the link handler for both", (t) => {
  const dir = tempDir(t);
  const calls = [];
  const caps = tui.getCapabilities();
  tui.setCapabilities({ ...caps, hyperlinks: true });
  t.after(() => tui.setCapabilities(caps));
  let command = false;
  const url = "file:///report.pdf";
  const create = () => {
    const screen = new tui.TuiAltScreen(new Terminal(), false, dir, {
      openUrl: (address) => calls.push("native " + address),
    });
    screen.setLayoutRoot(new tui.VStack([new tui.Text(Array(3).fill(tui.hyperlink("Report", url)).join("\n"), 0, 0)]));
    screen.start();
    screen.renderNow();
    t.after(() => screen.stop());
    return screen;
  };
  let screen = create();
  const initial = screen;
  const proxy = createInteractiveTuiReference(() => screen);
  const click = (row = 1) => {
    for (const end of ["M", "m"]) proxy.terminal.input("\x1b[<0;2;" + row + end);
  };
  const patch = hearLinkClicks(
    (address, outside) => {
      calls.push((outside ? "app " : "viewer ") + address);
      return true;
    },
    () => command,
  );
  t.after(() => patch.undo());
  assert.equal(
    hearLinkClicks(() => false),
    undefined,
  );
  click();
  screen = new tui.TuiMainScreen(new Terminal(), false, dir);
  assert.equal(proxy.mode, "regular");
  screen = create();
  click();
  command = true;
  click(2);
  patch.undo();
  click(3);
  screen = initial;
  click(2);
  assert.deepEqual(calls, ["viewer " + url, "viewer " + url, "app " + url, "native " + url, "native " + url]);
});

test("the first session shares the shortcuts' settings read; switching sessions picks up changes", async (t) => {
  const root = tempDir(t);
  setEnv(t, { PI_CODING_AGENT_DIR: root });
  sdk.initTheme("dark", false);
  const host = recordingPi();
  const { ctx } = recordingContext(root);
  Object.assign(ctx.ui, { theme: dark, getEditorText: () => "" });
  const settings = createSettings(root).load();
  settings.set("artifacts.enabled", false);
  const load = t.mock.method(SettingsStore.prototype, "load");
  richContent(host.pi);
  t.after(() => host.emit("session_shutdown", { reason: "quit" }, ctx));
  await host.emit("session_start", { reason: "startup" }, ctx);
  assert.equal(load.mock.callCount(), 1);
  assert.equal(host.tools.has("artifact"), false);
  await host.emit("session_shutdown", { reason: "switch" }, ctx);
  settings.set("artifacts.enabled", true);
  await host.emit("session_start", { reason: "resume" }, ctx);
  assert.equal(host.tools.has("artifact"), true);
});

test("a widget failure during TUI startup leaves no editor, transcript or image hooks behind", async (t) => {
  const root = tempDir(t);
  setEnv(t, { PI_CODING_AGENT_DIR: root });
  sdk.initTheme("dark", false);
  const host = recordingPi();
  richContent(host.pi);
  const { ctx } = recordingContext(root);
  Object.assign(ctx.ui, { theme: dark, getEditorText: () => "" });
  ctx.ui.setWidget = () => {
    throw new Error("widget refused");
  };
  const hooks = () => [
    tui.Editor.prototype.handlePaste,
    sdk.UserMessageComponent.prototype.rebuild,
    tui.Image.prototype.handleMouse,
  ];
  const native = hooks();
  t.after(() => host.emit("session_shutdown", { reason: "quit" }, ctx));
  await host
    .emit("session_start", { reason: "startup" }, ctx)
    .catch((error) => assert.match(error.message, /widget refused/));
  assert.deepEqual(hooks(), native);
});

test("shutdown during widget setup cannot leave a late session holding the editor", async (t) => {
  const root = tempDir(t);
  setEnv(t, { PI_CODING_AGENT_DIR: root });
  sdk.initTheme("dark", false);
  const host = recordingPi();
  richContent(host.pi);
  const { ctx } = recordingContext(root);
  let stop;
  ctx.ui.getEditorText = () => "";
  ctx.ui.setWidget = (_, widget) => {
    if (widget) stop ??= host.emit("session_shutdown", { reason: "quit" }, ctx);
  };
  const native = tui.Editor.prototype.handlePaste;
  t.after(() => host.emit("session_shutdown", { reason: "quit" }, ctx));
  await host.emit("session_start", { reason: "startup" }, ctx);
  await stop;
  assert.equal(tui.Editor.prototype.handlePaste, native);
  assert.equal(host.tools.size, 0);
});

test("changing the viewer setting reports a failed cleanup instead of rejecting on Pi's event loop", async (t) => {
  const root = tempDir(t);
  sdk.initTheme("dark", false);
  const { pi } = recordingPi();
  const { ctx, record } = recordingContext(root);
  Object.assign(ctx.ui, { theme: dark, getEditorText: () => "" });
  const settings = createSettings(root).load();
  const session = await RichSession.start(pi, ctx, settings, root);
  t.after(() => session.dispose());
  const opened = Promise.withResolvers();
  session.view((viewer) => opened.resolve(viewer));
  const viewer = await opened.promise;
  const original = viewer.dispose.bind(viewer);
  t.mock.method(viewer, "dispose", async () => {
    await original();
    throw new Error("The visual worker did not stop.");
  });
  settings.set("general.enabled", false);
  session.settingsChanged(["general.enabled"]);
  await until(
    () =>
      record.notices.some(
        ({ message, level }) => level === "warning" && message.includes("visual worker did not stop"),
      ),
    "the user sees the cleanup failure",
  );
  assert.equal(session.viewerPlace, undefined);
});

test("the artifact row follows the branch, ignoring malformed results and cancelled updates", async (t) => {
  const root = realpathSync(tempDir(t));
  setEnv(t, { PI_CODING_AGENT_DIR: root });
  sdk.initTheme("dark", false);
  const host = recordingPi();
  richContent(host.pi);
  const page = (title) => ({
    type: "message",
    message: {
      role: "toolResult",
      toolName: "artifact",
      details: { title, path: join(root, title + ".html") },
      content: [],
    },
  });
  const branch = [
    page("Earlier"),
    page("Latest"),
    page(42),
    { type: "message", message: { role: "user", content: "A file" } },
  ];
  const { ctx } = recordingContext(root, { branch });
  let row;
  let tray;
  Object.assign(ctx.ui, {
    theme: dark,
    getEditorText: () => "",
    setWidget(name, factory, options) {
      if (options?.placement === "belowEditor") {
        tray = name;
        row = factory({ requestRender() {} }, dark);
      }
      if (!factory && name === tray) {
        row?.dispose();
        row = undefined;
      }
    },
  });
  t.after(() => host.emit("session_shutdown", { reason: "quit" }, ctx));
  await host.emit("session_start", { reason: "resume" }, ctx);
  await until(() => row, "the resumed artifact");
  assert.match(row.render(50)[0], /Latest/);

  const path = branch[0].message.details.path;
  writeFileSync(path, "<p>Updated</p>");
  ctx.sessionManager.getLeafId = () => null;
  const loading = Promise.withResolvers();
  const shown = t.mock.method(RemoteDisplay.prototype, "present", () => loading.promise);
  const calls = t.mock.method(RichSession.prototype, "present");
  const stop = new AbortController();
  const tool = host.tools.get("artifact");
  const update = tool.execute("call", { title: "Stopped", path }, stop.signal, undefined, ctx);
  await until(() => shown.mock.callCount(), "the viewer is preparing an update to an earlier file");
  stop.abort();
  await assert.rejects(update, /aborted/);
  loading.resolve({ place: "side", kept: false, problems: [] });
  await assert.rejects(calls.mock.calls[0].result, /abort/i);
  assert.match(row.render(50)[0], /Latest/, "a late report for a file already in the gallery cannot replace the row");
  branch.splice(1);
  await host.emit("session_tree", {}, ctx);
  assert.match(row.render(50)[0], /Earlier/);
  branch.length = 0;
  await host.emit("session_tree", {}, ctx);
  assert.equal(row, undefined);
});

test("a queued artifact reply cannot reach the chat or redraw after the session ends", async (t) => {
  const send = t.mock.fn();
  const draw = t.mock.fn();
  const scope = sessionScope(tempDir(t), { api: { sendUserMessage: send }, screen: { requestRender: draw } });
  const outbox = new Outbox(scope, () => scope.requestRender());
  outbox.send("First", "Choices");
  scope.end();
  await Promise.resolve();
  assert.equal(send.mock.callCount(), 0);
  assert.equal(draw.mock.callCount(), 0);
});

test("a preview that finishes after shutdown cannot open a browser or leave temporary files", async (t) => {
  const root = tempDir(t);
  setEnv(t, { TMPDIR: root });
  const opened = [];
  const scope = sessionScope(root, {
    api: {
      exec: async (cmd, args) => {
        opened.push([cmd, args]);
        return { code: 0 };
      },
    },
  });
  const answers = new AnswerCommands(scope);
  const showing = answers.page("preview", "Sample answer", scope.ctx);
  scope.end();
  await answers.dispose();
  await showing;
  assert.deepEqual(opened, []);
  assert.deepEqual(
    readdirSync(root).filter((name) => name.startsWith("pi-rich-preview-")),
    [],
  );
});

test("disposal permanently closes the temporary writer and removes its earlier files", async (t) => {
  const root = tempDir(t);
  setEnv(t, { TMPDIR: root });
  const files = new TemporaryFiles();
  const first = await files.write("first.html", "one");
  assert.ok(existsSync(first));
  await files.dispose();
  assert.ok(!existsSync(first));
  await assert.rejects(files.write("late.html", "two"));
  assert.deepEqual(readdirSync(root), []);
});
