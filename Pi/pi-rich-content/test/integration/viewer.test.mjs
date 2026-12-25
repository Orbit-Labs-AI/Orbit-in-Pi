import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters as strip } from "node:util";
import { hearPictureClicks } from "../../src/viewer/picture-clicks.ts";
import { sdk, tui } from "../support/host.mjs";
import { items, page, LETTERS, viewerFixture as fixture } from "../support/viewer-stage.mjs";
import { settle } from "../support/viewer.mjs";
import { noisePng } from "../support/visual-fixtures.mjs";

test("beside the chat nothing is covered: the chat wraps into its columns and keeps the keyboard", (t) => {
  const f = fixture(t);
  f.lines();
  f.show(page, undefined, [page]);
  const lines = f.lines();
  assert.equal(f.root.render, tui.VStack.prototype.render);
  assert.match(lines[0], /^chat {76}│ Board .*Fit {2}Full {2}Browser {2}Close $/);
  assert.match(lines[1], /^[a-z]{80}│page0\.+$/);
  assert.match(lines.at(-1), /^> input *│ the status .*Click to type in the page · ⌃⇧V hide|Ctrl\+Shift\+V hide/);
  assert.deepEqual(f.stage.area, { columns: 79, rows: 38 });
  assert.equal(f.viewer.focused, false);
  f.terminal.input("hello");
  assert.equal(f.editor.typed, "hello");
  assert.deepEqual(f.stage.keys, []);
  f.viewer.close();
  assert.doesNotMatch(f.lines().join("\n"), /│|Board/);
  assert.equal(f.screen.layoutRoot, f.root);
  assert.deepEqual([f.stage.disposed, f.closed], [true, 1]);
});

test("a click gives the keyboard to the page, Esc gives it back to the chat, and a click in the chat takes it too", (t) => {
  const f = fixture(t);
  f.show(page, undefined, [page]);
  f.lines();
  f.click(100, 12);
  assert.equal(f.viewer.focused, true);
  assert.deepEqual(f.stage.events, [
    ["press", 19, 11],
    ["release", 19, 11],
    ["click", 19, 11],
  ]);
  f.terminal.input("x");
  assert.deepEqual([f.stage.keys, f.editor.typed], [["x"], ""]);
  assert.match(f.lines().at(-1), /Keys go to the page · Esc back to the chat/);
  f.terminal.input("\x1b");
  assert.deepEqual([f.viewer.focused, f.viewer.isOpen], [false, true]);
  f.terminal.input("y");
  assert.equal(f.editor.typed, "y");
  f.click(100, 12);
  f.click(3, 39);
  assert.equal(f.viewer.focused, false);
});

test("buttons of the title bar work without taking the keyboard, and disappear in order when it is narrow", (t) => {
  const f = fixture(t);
  f.show();
  const press = (label) => {
    const line = f.lines()[0];
    f.click(line.lastIndexOf(label), 0);
  };
  assert.match(f.lines()[0], /‹ {2}2\/3 {2}› {2}Fit {2}Full {2}Close $/);
  press("›");
  assert.equal(f.viewer.item.key, "three");
  press("›");
  assert.equal(f.viewer.item.key, "one", "the end leads to the beginning");
  press("‹");
  assert.equal(f.viewer.item.key, "three");
  assert.deepEqual(
    f.stages.map((stage) => stage.disposed),
    [true, true, true, false],
  );
  press("Fit");
  assert.deepEqual(f.stage.keys, ["button"]);
  assert.equal(f.viewer.focused, false);
  press("Close");
  assert.equal(f.viewer.isOpen, false);
  const narrow = fixture(t, { columns: 34 });
  narrow.show(page, { placement: "full", focus: true }, [page, ...items]);
  assert.match(narrow.lines()[0], /^ Board *‹ {2}1\/4 {2}› {2}Close $/);
});

test("without room for both, or outside fullscreen mode, the viewer covers the screen and has the keyboard", (t) => {
  for (const options of [{ columns: 90 }, { mode: "regular" }]) {
    const f = fixture(t, options);
    assert.equal(f.viewer.canDock(), false);
    f.show(items[0], { placement: "side", focus: false });
    assert.equal(f.viewer.placement, "full");
    assert.equal(f.viewer.focused, true);
    assert.equal(f.stage.item, items[0]);
    f.lines();
    assert.equal(f.stage.area.columns, f.terminal.columns);
    f.terminal.input("\x1b");
    assert.equal(f.viewer.isOpen, false);
    f.terminal.input("z");
    assert.equal(f.editor.typed, "z");
  }
});

test("a dialog that opens while the viewer covers the screen is seen and answered, and the viewer comes back after it", async (t) => {
  sdk.initTheme("dark", false);
  for (const options of [{}, { mode: "regular", rows: 12 }]) {
    const f = fixture(t, options),
      answers = [];
    const ask = (title) =>
      f.place(
        new sdk.ExtensionSelectorComponent(
          title,
          ["Yes", "No"],
          (answer) => {
            answers.push(answer);
            f.place(f.editor);
          },
          () => f.place(f.editor),
          { tui: f.screen },
        ),
      );
    const view = () => {
      f.terminal.writes.length = 0;
      return f.lines().join("\n");
    };
    f.show(items[0], { placement: "full", focus: true });
    assert.match(view(), /Picture one/);
    ask("Delete 3 files?");
    assert.match(view(), /Delete 3 files\?/);
    if (!options.mode) assert.doesNotMatch(view(), /Picture one/);
    f.terminal.input("\r");
    assert.deepEqual([answers, f.stage.keys], [["Yes"], []], "the key answers what is seen");
    assert.match(view(), /Picture one/);
    await settle();
    assert.equal(f.viewer.focused, true);
    f.terminal.input("x");
    assert.deepEqual([f.stage.keys, f.editor.typed], [["x"], ""]);
    ask("And this?");
    f.show(items[1], { placement: "full", focus: false });
    assert.match(view(), /Picture two/, "a picture the user opens meanwhile is shown");
    await settle();
    f.terminal.input("q");
    assert.match(view(), /And this\?/, "and leaves the dialog as it was");
  }
});

test("Full and Side move the same item, with what was done to it, from one place to the other", (t) => {
  const f = fixture(t);
  f.show(page, undefined, [page]);
  f.click(f.lines()[0].lastIndexOf("Full"), 0);
  assert.match(f.lines()[0], /^ Board .*Side {2}Browser {2}Close $/);
  assert.equal(f.stages.length, 1);
  assert.equal(f.viewer.focused, true);
  f.terminal.input("\x1b[13;3u");
  f.lines();
  assert.equal(f.viewer.placement, "side");
  assert.equal(f.stages.length, 1);
  assert.equal(f.stage.disposed, false);
});

test("keys: the page gets all but the viewer's own, a picture leaves the arrows to it", (t) => {
  const f = fixture(t);
  f.show(page, { placement: "side", focus: true }, [page, ...items]);
  f.stage.editing = true;
  for (const key of ["q", "o", "f", "\x1b[C"]) f.terminal.input(key);
  assert.deepEqual(f.stage.keys, ["q", "o", "f", "\x1b[C"]);
  f.terminal.input("\x0f");
  assert.deepEqual(f.opened, ["page"], "Ctrl+O opens it outside");
  f.terminal.input("\x0e");
  assert.equal(f.viewer.item.key, "one", "Ctrl+N goes on");
  f.terminal.input("\x1b[C");
  assert.equal(f.viewer.item.key, "two");
  f.terminal.input("\x1b[D");
  f.terminal.input("\x1b[F");
  assert.equal(f.viewer.item.key, "three");
  f.terminal.input("\x1b[118;6u");
  assert.equal(f.viewer.state, "away", "the shortcut hides it");
  f.terminal.input("!");
  assert.equal(f.editor.typed, "!");
});

test("a hidden viewer keeps its stage until ten minutes away, not ten minutes from the first hide", (t) => {
  const f = fixture(t);
  f.show(page, { placement: "side", focus: true });
  const stage = f.stage;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  f.viewer.setVisible(false, true);
  f.viewer.reconcile();
  assert.equal(f.viewer.state, "away");
  assert.equal(f.editor.focused, true);
  t.mock.timers.tick(599999);
  f.viewer.setVisible(true, true);
  t.mock.timers.tick(600000);
  assert.equal(f.viewer.state, "shown");
  assert.equal(f.stage, stage);
  f.viewer.setVisible(false, true);
  t.mock.timers.tick(600000);
  assert.equal(f.viewer.state, "closed");
  assert.equal(stage.disposed, true);
  assert.equal(f.closed, 1);
});

test("a viewer that comes back gives the keyboard to whoever had it, and to nobody who writes at the prompt", (t) => {
  const f = fixture(t);
  for (const [had, free, has] of [
    [true, true, true],
    [true, false, false],
    [false, true, false],
  ]) {
    f.show(page, { placement: "side", focus: true });
    if (!had) f.screen.setFocus(f.editor);
    f.viewer.setVisible(false, true);
    assert.equal(f.editor.focused, true, "the chat has it meanwhile");
    f.viewer.setVisible(true, free);
    assert.deepEqual([f.viewer.focused, f.editor.focused], [has, !has]);
    f.viewer.close();
  }
});

test("only a page learns that a key was let go", (t) => {
  const f = fixture(t);
  f.show(page, { placement: "side", focus: true }, [page, ...items]);
  f.terminal.input("\x1b[97;1:3u");
  assert.deepEqual(f.stage.keys, ["\x1b[97;1:3u"]);
  f.terminal.input("\x0e");
  f.terminal.input("\x1b[113;1:3u");
  assert.deepEqual([f.stage.keys, f.viewer.isOpen], [[], true]);
});

test("a question of the page is answered with a click or a key, and Esc means no instead of leaving", (t) => {
  const f = fixture(t);
  f.show(page, { placement: "side", focus: true }, [page]);
  f.stage.ask("Delete 14 builds?");
  const line = f.lines().at(-1);
  assert.match(line, /│ Delete 14 builds\? {2}Yes {2}No/);
  f.click(line.indexOf("Yes"), 39);
  assert.deepEqual(f.stage.answers, [true]);
  f.stage.ask(`Again? ${LETTERS.repeat(8)}`);
  const lines = f.lines(),
    from = lines.findIndex((line) => /│ Again\?/.test(line));
  assert.equal(
    lines
      .slice(from)
      .map((line) => line.slice(81))
      .join("")
      .replace(/\s/g, ""),
    `Again?${LETTERS.repeat(8)}YesNo`,
    "a long one takes the rows it needs",
  );
  assert.match(lines[from - 1], /│page/);
  f.stage.ask(LETTERS.repeat(80));
  assert.match(f.lines().at(-2), /… $/, "but at most half of them");
  assert.match(f.lines()[19], /│page/);
  f.stage.ask("Again?");
  f.terminal.input("\x1b");
  assert.deepEqual(f.stage.keys, ["\x1b"], "the page's stage decides");
  assert.equal(f.viewer.focused, true);
});

test("a notice replaces the status for a while, without the control characters a page put in", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t);
  f.show();
  f.stage.host.notice("Saved to \x1b[2J/tmp/a\nb");
  assert.match(f.lines().at(-1), /│ Saved to \/tmp\/a b/);
  t.mock.timers.tick(4100);
  assert.match(f.lines().at(-1), /│ the status/);
  f.show({ ...items[0], key: "odd", title: "Synthetic 界 \x1b]0;bad\x07\n\ttitle" });
  assert.match(f.lines()[0], /│ Synthetic 界 {3}title/);
});

test("dragging the edge changes the share of the screen, which stays when the window changes", async (t) => {
  const f = fixture(t);
  f.show();
  f.lines();
  f.send(0, 80, 10);
  f.send(32, 60, 10);
  f.send(0, 60, 10, "m");
  f.lines();
  assert.equal(f.stage.area.columns, 99);
  f.terminal.columns = 200;
  f.lines();
  await settle();
  f.lines();
  assert.equal(f.stage.area.columns, 124);
  f.terminal.columns = 80;
  f.lines();
  await settle();
  assert.equal(f.viewer.isOpen, false, "no room for both");
});

test("every size of screen gets rows that fit it", (t) => {
  for (const [columns, rows] of [
    [1, 1],
    [2, 3],
    [3, 4],
    [8, 5],
    [400, 90],
  ]) {
    const f = fixture(t, { columns, rows });
    f.show(items[0], { placement: "full", focus: true });
    const lines = f.viewer.render(columns);
    assert.ok(lines.length <= rows, `${lines.length} rows of ${rows}`);
    assert.ok(
      lines.every((line) => tui.visibleWidth(line) <= columns),
      `${columns}×${rows}`,
    );
  }
});

test("text selected in the chat beside the panel is only the chat's", (t) => {
  const f = fixture(t, { chat: [new tui.Text("first line of the chat\nsecond line of the chat", 0, 0)] });
  f.show(page, undefined, [page]);
  f.lines();
  f.send(0, 6, 0);
  f.send(32, 70, 1);
  f.send(0, 70, 1, "m");
  assert.deepEqual(f.copied, ["line of the chat\nsecond line of the chat"]);
  assert.deepEqual(f.stage.events, []);
});

const picture = (rows, columns) =>
  new tui.Image(
    noisePng(columns * 8, rows * 16).toString("base64"),
    "image/png",
    { fallbackColor: (text) => text },
    { maxWidthCells: columns },
  );

test("a chat picture beside the panel hides nothing of it, also when half of it is scrolled away", (t) => {
  const f = fixture(t, {
    rows: 20,
    chat: [picture(12, 30), new tui.Text(Array.from({ length: 12 }, (_, index) => `line ${index}`).join("\n"), 0, 0)],
  });
  f.show(page, undefined, [page]);
  const raw = () => {
    f.screen.renderNow();
    return f.screen.getScreenLines();
  };
  let lines = raw();
  // 24 rows of chat in 19: the picture's first five are scrolled away.
  assert.match(lines[0], /\x1b_G[^;]*,y=80,h=112,r=7;/);
  assert.match(lines[0], /\x1b\[81G.*Board/);
  f.scroll.scrollTo(0);
  lines = raw();
  assert.match(lines[0], /\x1b_G[^;]*r=12/);
  assert.doesNotMatch(lines[0], /,h=/);
  assert.match(lines[0], /\x1b\[81G.*Board/);
  assert.ok(lines.slice(1, 19).every((line, row) => strip(line).includes(`page${row}`)));
  f.viewer.close();
  assert.equal(Object.hasOwn(tui.TuiAltScreen.prototype, "compositeOverlays"), false, "Pi's own method is back");
});

test("a click on a chat picture opens it; beside it, and while the extension is off, nothing happens", (t) => {
  let on = true;
  const seen = [];
  const clicks = hearPictureClicks((data, mimeType) => {
    seen.push([data.length, mimeType]);
    return on;
  });
  t.after(() => clicks.undo());
  assert.equal(
    hearPictureClicks(() => true),
    undefined,
    "a second owner stays out of the way",
  );
  const f = fixture(t, { chat: [picture(10, 30)] });
  f.lines();
  f.click(5, 5);
  assert.equal(seen.length, 1);
  assert.equal(seen[0][1], "image/png");
  f.click(40, 5);
  assert.equal(seen.length, 1);
  on = false;
  f.click(5, 5);
  assert.equal(seen.length, 2);
  clicks.undo();
  assert.equal("handleMouse" in tui.Image.prototype, false);
  f.click(5, 5);
  assert.equal(seen.length, 2);
});

test("a new picture with the same label replaces both the selected item and the pixels on stage", (t) => {
  const f = fixture(t);
  const first = { ...items[0], key: "[Image #1]", data: "A" },
    second = { ...first, data: "B" };
  f.show(first, undefined, [first]);
  const prior = f.stage;
  f.show(second, undefined, [second]);
  assert.equal(f.viewer.item.data, "B");
  assert.equal(f.stage.item.data, "B");
  assert.equal(prior.disposed, true);
});

test("loss of a side panel releases its unfocused stage and notifies the host exactly once", async (t) => {
  const f = fixture(t);
  f.show();
  f.lines();
  const stage = f.stage;
  f.screen.setLayoutRoot(f.root);
  f.lines();
  f.viewer.reconcile();
  assert.equal(f.viewer.isOpen, false);
  await settle();
  assert.equal(stage.disposed, true);
  assert.equal(f.closed, 1);
  f.viewer.close();
  assert.equal(f.closed, 1);
});

test("a refused full-screen overlay does not leave an invisible viewer open", async (t) => {
  const f = fixture(t);
  f.scope.ctx.ui.custom = async () => {
    throw new Error("overlay unavailable");
  };
  f.show(items[0], { placement: "full", focus: true });
  await settle();
  assert.equal(f.viewer.isOpen, false);
  assert.equal(f.closed, 1);
  assert.equal(f.stage.disposed, true);
});

test("a docked picture tells the user that Esc returns to the chat without closing it", (t) => {
  const f = fixture(t);
  f.show(items[0], { placement: "side", focus: true });
  const footer = f.lines().at(-1);
  assert.match(footer, /Esc .*chat/i);
  f.terminal.input("\x1b");
  assert.ok(f.viewer.isOpen);
  assert.equal(f.editor.focused, true);
});

test("a pane of its own names the keys that work where the keyboard is, and shows who has it", (t) => {
  const f = fixture(t, { columns: 90 });
  const pane = { focusChat() {}, focused: false };
  Object.assign(f.scope, { pane });
  f.show(page, { placement: "full", focus: true }, [page]);
  const drawn = () => {
    f.screen.invalidate();
    return [f.lines().at(-1).trim(), f.screen.getScreenLines()[0]];
  };
  const [away, title] = drawn();
  assert.match(away, /^the status .*Click to type in the page · (?:⌃⇧V|Ctrl\+Shift\+V) hide$/);
  pane.focused = true;
  const [here, lit] = drawn();
  assert.match(here, /Keys go to the page · Esc back to the chat$/);
  assert.notEqual(lit, title);
});

test("a long path gives way to the hint on how to get out, and keeps the name of the file", (t) => {
  const f = fixture(t);
  f.show(page, undefined, [page]);
  f.lines();
  f.click(100, 12);
  f.stage.status = () => `~/${"projects/".repeat(12)}方案.docx`;
  assert.match(f.lines().at(-1), /│ ….*projects\/方案\.docx +Esc back to the chat/);
});
