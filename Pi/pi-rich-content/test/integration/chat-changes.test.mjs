import assert from "node:assert/strict";
import { test } from "node:test";
import { recordingContext, recordingPi } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { setEnv, tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { RichSession } from "../../src/app/session.ts";
import { dockBeside } from "../../src/pane/layout.ts";
import { MathCache } from "../../src/pictures/math-cache.ts";
import { VisualCache } from "../../src/pictures/visual-cache.ts";
import { createSettings } from "../../src/settings.ts";
import { sdk, tui } from "../support/host.mjs";
import { TerminalImages } from "../support/terminal.mjs";
import { capabilities, dark, frame, PNG, settle, Terminal } from "../support/viewer.mjs";

const TEXT = (n) => `## Answer ${n}\n\nProse with $x_{${n}}$ in it, and code:\n\n\`\`\`js\nconst n = ${n};\n\`\`\``;
/** As wide as the chat: each width needs a picture of its own. */
const NUMBERED = (n) => `Answer ${n}\n\n$$y_{${n}} = 1 \\tag{${n}}$$`;
const DIAGRAM = (n) => `Answer ${n}\n\n\`\`\`mermaid\nflowchart TB\nA${n} --> B\n\`\`\``;

/** Drawn as a Markdown of its own within the answer. */
const FRAMED = (n) => `Answer ${n}\n\n<div><img src="./p${n}.png" alt="P"></div>`;

/** A running session with these answers on Pi's fullscreen screen, and a list of every answer that is laid out. */
async function running(t, sources, { columns = 120, rows = 60 } = {}) {
  const directory = tempDir(t);
  setEnv(t, { PI_CODING_AGENT_DIR: directory });
  capabilities(t);
  sdk.initTheme("dark", false);
  const { mock: typeset } = t.mock.method(MathCache.prototype, "get", ({ cells, source }) => {
    const wide = source.includes("\\tag") ? cells.maxColumns : 4;
    return { data: PNG, widthPx: 1, heightPx: 1, columns: wide, rows: 1 };
  });
  t.mock.method(VisualCache.prototype, "drawing", (request, key) => ({ state: "ready", key, frame: frame(request) }));
  const images = new TerminalImages();
  const terminal = Object.assign(new Terminal(), { columns, rows, write: (text) => images.write(text) });
  const screen = new tui.TuiAltScreen(terminal, false, directory);
  const chat = new tui.Container(),
    below = new tui.Container();
  const view = new tui.ScrollView(chat, { primary: true, follow: "end", scrollbar: "hidden" });
  screen.setLayoutRoot(
    new tui.VStack([
      { component: view, basis: 0, grow: 1, shrink: 1, minSize: 1 },
      { component: below, basis: "auto", grow: 0, shrink: 1, minSize: 1 },
    ]),
  );
  let native = {};
  let editor;
  const { pi } = recordingPi({ getSettings: () => structuredClone(native) });
  const { ctx } = recordingContext(directory);
  Object.assign(ctx.ui, {
    theme: dark,
    getEditorText: () => editor?.getText() ?? "",
    getEditorComponent: () => undefined,
    setWidget: (_name, widget) => widget && below.addChild(widget(screen)),
  });
  ctx.sessionManager.getLeafId = () => null;
  const settings = createSettings(directory).load();
  const session = await RichSession.start(pi, ctx, settings, directory, false);
  const unsubscribe = settings.subscribe((keys) => session.settingsChanged(keys));
  let laidOut = [];
  const transformers = [
    (text, context) => {
      laidOut.push(/Answer (\d+)/.exec(text)?.[1]);
      return session.transform(text, context);
    },
  ];
  const answers = sources.map((text) => {
    const answer = new sdk.AssistantMessageComponent(
      undefined,
      false,
      sdk.getMarkdownTheme(),
      "Thinking",
      1,
      transformers,
    );
    chat.addChild(answer);
    const say = (said, streaming) =>
      answer.updateContent(
        { role: "assistant", content: [{ type: "text", text: said }], stopReason: "stop" },
        streaming,
      );
    say(text, false);
    return say;
  });
  screen.start();
  const asked = t.mock.method(screen, "requestRender").mock;
  t.after(async () => {
    unsubscribe();
    screen.stop();
    await session.dispose();
  });
  /** Draws until Pi has nothing more to draw; the answers that were laid out, in their order. */
  const draw = async (change = () => undefined) => {
    laidOut = [];
    await change();
    do {
      screen.renderNow();
      await settle();
      await settle();
    } while (screen.renderRequested);
    return laidOut;
  };
  await draw();
  return {
    answers,
    below,
    chat,
    draw,
    images,
    screen,
    session,
    /** Changes something that has to ask for a frame by itself, and draws it. */
    follow: (change) =>
      draw(async () => {
        const before = asked.callCount();
        change();
        await until(() => asked.callCount() > before, "a frame is asked for");
      }),
    /** Pi's input field below the chat, with a draft in it. */
    prompt(draft) {
      editor = new sdk.CustomEditor(screen, { borderColor: (text) => text, selectList: {} }, tui.getKeybindings());
      editor.setText(draft);
      below.addChild(editor);
      return editor;
    },
    settings,
    terminal,
    typeset,
    view,
    /** What Pi's own settings are from now on; Pi tells nobody. */
    set native(value) {
      native = value;
    },
    /** Every picture on show is in the terminal, wherever one scrolls. */
    async everywhere() {
      const height = chat.render(session.scope.surface.columns).length;
      for (let top = 0; top < height; top += terminal.rows - 10) {
        await draw(() => view.scrollTo(top));
        const { missing } = images.missing(screen.getScreenLines());
        assert.equal(missing, 0, `pictures missing at row ${top}`);
      }
      await draw(() => view.scrollToEnd());
    },
  };
}

const ids = (list) => list.map(String);

test("another height of the window lays out only the answers whose pictures have to follow it", async (t) => {
  const sources = Array.from({ length: 24 }, (_, n) => (n % 8 === 3 ? DIAGRAM(n) : TEXT(n)));
  sources[11] = FRAMED(11);
  const f = await running(t, sources);
  const formulas = () => {
    const { bytes, images } = f.session.renderer.status.images;
    return { bytes, images };
  };
  const before = formulas();
  assert.equal(before.images, 21);
  const texts = f.chat.children.map((answer) => answer.render(120));
  assert.deepEqual(await f.draw(() => (f.terminal.rows = 61)), [], "a diagram takes 24 rows at most, and has them");
  assert.deepEqual(await f.draw(() => (f.terminal.rows = 30)), ids([3, 11, 19]));
  const rows = f.chat.children.map((answer) => answer.render(120));
  rows.forEach((now, n) => {
    if (n % 8 === 3) assert.ok(now.length < texts[n].length, "a diagram fits the lower window");
    else assert.equal(now, texts[n], "text is the very same rows");
  });
  assert.deepEqual(formulas(), before, "and no formula is dropped");
  await f.everywhere();
  assert.deepEqual(await f.draw(() => (f.terminal.rows = 60)), ids([3, 11, 19]));
  await f.everywhere();
  // While an answer comes in, Pi keeps the blocks it has drawn: the diagram among them follows the window as well.
  f.answers.at(-1)(`${DIAGRAM(23)}\n\nText`, true);
  await f.draw();
  f.answers.at(-1)(`${DIAGRAM(23)}\n\nText goes on`, true);
  await f.draw();
  assert.deepEqual(await f.draw(() => (f.terminal.rows = 30)), ids([3, 11, 19, 23]));
});

test("formulas and diagrams ask together which image protocol the terminal can use", async (t) => {
  const f = await running(t, [TEXT(0), DIAGRAM(1), TEXT(2), DIAGRAM(3)]);
  const surface = f.session.scope.surface;
  const protocol = t.mock.getter(surface, "protocol").mock;
  f.terminal.columns = 111;
  f.chat.render(surface.columns);
  assert.equal(protocol.callCount(), 1, "before the terminal gets the new pictures");
  await f.draw();
  await f.everywhere();
});

test("a panel beside the chat, whatever its width, leaves no picture behind that nobody shows", async (t) => {
  const f = await running(
    t,
    Array.from({ length: 40 }, (_, n) => (n % 10 === 3 ? DIAGRAM(n) : NUMBERED(n))),
  );
  const everything = { formulas: f.session.renderer.status.images.images, terminal: f.images.held.size };
  assert.equal(everything.formulas, 36);
  const panel = { render: (width) => ["-".repeat(width)], invalidate() {} };
  let dock;
  const same = async (change, columns) => {
    assert.equal((await f.draw(change)).length, 40, "every answer is laid out once");
    assert.equal(f.session.scope.surface.columns, columns);
    assert.ok(f.chat.render(columns).every((row) => tui.visibleWidth(row) <= columns));
    assert.equal(f.session.renderer.status.images.images, everything.formulas, `formulas kept at ${columns} columns`);
    assert.ok(f.images.held.size <= everything.terminal, `the terminal holds ${f.images.held.size} pictures`);
  };
  let columns = 40;
  await same(() => (dock = dockBeside(f.session.scope.surface, panel, () => columns)), 80);
  for (let width = 41; width < 50; width++) await same(() => (columns = width), 120 - width);
  await f.everywhere();
  await same(() => (f.terminal.columns = 110), 61);
  await same(() => dock.remove(), 110);
  await f.everywhere();
});

test("the input field keeps its pictures while the chat is laid out again, also those scrolled out of it", async (t) => {
  const f = await running(t, [TEXT(0), NUMBERED(1)], { rows: 24 });
  const editor = f.prompt(Array.from({ length: 30 }, (_, n) => `Line $a_{${n}}$`).join("\n"));
  await f.draw();
  const panel = { render: () => [], invalidate() {} };
  let dock;
  for (const change of [
    () => (f.terminal.columns = 100),
    () => (dock = dockBeside(f.session.scope.surface, panel, () => 40)),
    () => dock.remove(),
    () => (f.terminal.rows = 40),
  ]) {
    await f.draw(change);
    for (const line of [0, 29]) {
      editor.state.cursorLine = line;
      await f.draw();
      const { missing, shown } = f.images.missing(f.below.render(f.session.scope.surface.columns));
      assert.ok(shown > 3 && missing === 0, `${missing} of ${shown} missing at line ${line}`);
    }
  }
});

test("a preview before the chat draws at its new width neither retires nor strands the chat's pictures", async (t) => {
  const f = await running(
    t,
    Array.from({ length: 40 }, (_, n) => NUMBERED(n)),
  );
  const count = () => f.session.renderer.status.images.images;
  assert.equal(count(), 40);
  f.terminal.columns = 98;
  new tui.Markdown("temporary preview", 0, 0, sdk.getMarkdownTheme()).render(44);
  await settle();
  assert.equal(count(), 40, "nothing goes until the old frame has left the screen");
  await f.draw();
  assert.equal(count(), 40, "only the pictures of the new width remain");
  await f.everywhere();
});

test("a key that comes between a new width and its frame costs the chat none of its formulas", async (t) => {
  const f = await running(
    t,
    Array.from({ length: 30 }, (_, n) => TEXT(n)),
  );
  const editor = f.prompt("draft $a$");
  await f.draw();
  const { images } = f.session.renderer.status.images;
  const before = f.typeset.callCount();
  f.terminal.columns = 100;
  // Up has to know the rows of the field, and with them its pictures.
  editor.handleInput("\x1b[A");
  await settle();
  assert.equal(f.session.renderer.status.images.images, images, "nothing is dropped before the chat is drawn");
  assert.equal((await f.draw()).length, 30);
  assert.equal(f.session.renderer.status.images.images, images);
  const chat = f.typeset.calls.slice(before).filter(({ arguments: [{ source }] }) => source.startsWith("x_"));
  assert.equal(chat.length, 0, "and nothing is typeset again");
});

test("a setting lays out the chat only if the chat follows it", async (t) => {
  const f = await running(t, [TEXT(0), DIAGRAM(1), NUMBERED(2)]);
  for (const [key, value] of [
    ["keys.viewer", "ctrl+alt+x"],
    ["keys.reply", ""],
    ["artifacts.open", "off"],
    ["artifacts.libraries", false],
    ["viewer.place", "window"],
    ["attachments.preview", false],
    ["replies.bar", false],
    ["input.dock", true],
  ])
    assert.deepEqual(await f.follow(() => f.settings.set(key, value)), [], key);
  assert.deepEqual(await f.follow(() => f.settings.set("render.frames", "boxed")), ids([0, 1, 2]));
});

test("switching rich content off gives the terminal back the pictures even of formulas outside the window", async (t) => {
  const f = await running(
    t,
    Array.from({ length: 40 }, (_, n) => (n === 38 ? DIAGRAM(n) : NUMBERED(n))),
  );
  assert.equal(f.session.renderer.status.images.images, 39);
  assert.ok(f.images.held.size > 0);
  await f.follow(() => f.settings.set("general.enabled", false));
  assert.equal(f.session.renderer.status.images.images, 0);
  assert.equal(f.images.held.size, 0);
  await f.follow(() => f.settings.set("general.enabled", true));
  assert.equal(f.session.renderer.status.images.images, 39);
  await f.everywhere();
});

test("chips below sent messages come and go with their setting, also below those that are there already", async (t) => {
  const f = await running(t, [TEXT(0)]);
  const send = (text) => {
    const message = new sdk.UserMessageComponent(text, sdk.getMarkdownTheme());
    f.chat.addChild(message);
    return () => message.render(120).map(tui.stripTerminalSequences).join("\n");
  };
  const path = import.meta.filename;
  const first = send(`Look at [File #1]\n\n[File #1: ${path}]`);
  assert.match(first(), /1 attachment/);
  assert.deepEqual(await f.follow(() => f.settings.set("attachments.transcript", false)), []);
  assert.doesNotMatch(first(), /1 attachment/);
  assert.match(first(), /\[File #1: /, "the message as it was sent");
  const second = send(`And at [File #2]\n\n[File #2: ${path}]`);
  assert.doesNotMatch(second(), /1 attachment/);
  await f.follow(() => f.settings.set("attachments.transcript", true));
  for (const said of [first, second]) assert.match(said(), /1 attachment/);
  await f.follow(() => f.settings.set("general.enabled", false));
  assert.doesNotMatch(second(), /1 attachment/, "off is Pi as it is without the plugin");
});

test("a change in Pi's own settings shows as soon as its menu closes", async (t) => {
  const f = await running(t, [TEXT(0), DIAGRAM(1)]);
  const said = () => f.chat.render(120).map(tui.stripTerminalSequences).join("\n");
  const editor = f.prompt("");
  /** Pi's menu gives its place back to the input field. */
  const close = () => editor.invalidate();
  close();
  f.native = { terminal: { showImages: false } };
  assert.deepEqual(await f.follow(close), ids([0, 1]));
  assert.match(said(), /Images disabled/);
  assert.equal(f.images.held.size, 0);
  f.native = { markdown: { mermaid: "off" } };
  assert.deepEqual(await f.follow(close), ids([0, 1]));
  assert.match(said(), /A1 --> B/, "a diagram is its source again");
});
