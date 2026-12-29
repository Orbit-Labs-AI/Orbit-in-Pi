import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters as strip } from "node:util";
import { documentItem } from "../../src/viewer/media.ts";
import { hearPictureClicks } from "../../src/viewer/picture-clicks.ts";
import { MessageStage } from "../../src/viewer/stage.ts";
import { sdk, tui } from "../support/host.mjs";
import { items, page, LETTERS, viewerFixture as fixture } from "../support/viewer-stage.mjs";
import { light, settle } from "../support/viewer.mjs";
import { noisePng } from "../support/visual-fixtures.mjs";

test("beside the chat nothing is covered: the chat wraps into its columns and keeps the keyboard", (t) => {
  const f = fixture(t);
  f.lines();
  f.show(page, undefined, [page]);
  const lines = f.lines();
  assert.equal(f.root.render, tui.VStack.prototype.render);
  assert.match(lines[0], /^chat {76}│ Board .*Fit {2}Full {2}Browser {2}More {2}Close $/);
  assert.match(lines[1], /^[a-z]{80}│page0\.+$/);
  assert.match(lines.at(-1), /^> input *│ the status .*Click to type in the page · ⌃⇧V hide|Ctrl\+Shift\+V hide/);
  assert.deepEqual(f.stage.area, { columns: 79, rows: 38 });
  assert.equal(f.scope.surface.columns, 80, "what draws in the chat knows how wide it is now");
  assert.equal(f.viewer.focused, false);
  f.terminal.input("hello");
  assert.equal(f.editor.typed, "hello");
  assert.deepEqual(f.stage.keys, []);
  f.viewer.close();
  assert.doesNotMatch(f.lines().join("\n"), /│|Board/);
  assert.equal(f.screen.layoutRoot, f.root);
  assert.equal(f.scope.surface.columns, 160);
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
  assert.match(f.lines()[0], /‹ {2}2\/3 {2}› {2}Fit {2}Full {2}More {2}Close $/);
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
  assert.match(narrow.lines()[0], /^ Board {2}Fit {2}Browser {2}More {2}Close $/);
  assert.match(narrow.lines().at(-1), /^ {2}‹ {3}1\/4 {3}› {2} *Esc hide/, "the way through the gallery goes below");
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
  assert.match(f.lines()[0], /^ Board .*Side {2}Browser {2}More {2}Close $/);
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
  const said = () =>
    f
      .lines()
      .map((line) => line.slice(81))
      .join("\n");
  assert.match(said(), /page31[^]*─ The page asks ─+\n\s+Delete 14 builds\?\s+Esc no {2}Enter yes *$/);
  f.click(f.lines().at(-1).indexOf("yes"), 39);
  assert.deepEqual(f.stage.answers, [true]);
  assert.match(f.lines().at(-1), /the status/);
  for (const [key, answer] of [
    ["y", true],
    ["\r", true],
    ["n", false],
    ["\x1b", false],
  ]) {
    f.stage.answers.length = 0;
    f.stage.ask("Again?");
    f.lines();
    f.terminal.input(key);
    assert.deepEqual(f.stage.answers, [answer], JSON.stringify(key));
  }
  assert.deepEqual([f.stage.keys, f.viewer.focused], [[], true], "the page hears nothing of it");
});

test("a key arriving before the picture path was drawn does not approve it", (t) => {
  const f = fixture(t);
  f.show();
  let opened = false;
  const path = `/outside/${"archive/".repeat(40)}report.jpg`;
  const stage = new MessageStage(f.stage.host, path, {
    action: { key: "s", label: "Show it", run: () => (opened = true) },
  });
  stage.key("s");
  assert.equal(opened, false);
  assert.equal(stage.question.text, path);
  stage.question.answer(false);
  assert.equal(opened, false);
  assert.equal(stage.question, undefined);
  stage.render({ columns: 100, rows: 40 });
  stage.key("s");
  assert.equal(opened, true, "the whole path was visible");
});

test("nobody can say yes to a question before its end was on the screen, however small that is", (t) => {
  const address = `https://example.org/share?${LETTERS.repeat(80)}&end=773`;
  for (const [columns, rows] of [
    [32, 10],
    [40, 15],
    [80, 24],
    [200, 60],
  ]) {
    const f = fixture(t, { columns, rows });
    f.show(page, { placement: "full", focus: true }, [page, ...items]);
    f.stage.ask(`Let the page open this address?\n${address}`);
    let read = "";
    for (let screens = 0; !/Enter yes/.test(f.lines().at(-1)); screens++) {
      assert.ok(screens < 80, "Enter leads to the end");
      assert.match(f.lines().at(-1), /Esc no {2}Enter read on/);
      read += f.lines().slice(1, -1).join("").replace(/\s/g, "");
      f.terminal.input("y");
      f.click(f.lines().at(-1).indexOf("Enter") + 14, rows - 1);
      assert.deepEqual(f.stage.answers, [], `${columns}×${rows}`);
      f.terminal.input("\r");
    }
    read += f.lines().slice(1, -1).join("").replace(/\s/g, "");
    assert.match(read, /&end=773/);
    f.terminal.input("\r");
    assert.deepEqual(f.stage.answers, [true]);
  }
});

test("who types on when the page wants to leave has not seen the question, and says no", (t) => {
  const f = fixture(t);
  f.show(page, { placement: "side", focus: true }, [page]);
  for (const typed of ["s", "\x1b[200~yes\x1b[201~"]) {
    f.stage.ask("Let the page open this address?");
    f.stage.question.wary = true;
    f.lines();
    f.terminal.input(typed);
    assert.deepEqual(f.stage.answers.splice(0), [false], typed);
  }
});

test("what the bars have no room for is one press away, by click, key and finger, from 32 columns up", (t) => {
  const title = `Report ${LETTERS.repeat(3)} end of the title`;
  const path = `/work/${LETTERS.repeat(4)}/end-of-the-path.md`;
  const long = { ...page, title };
  for (const [columns, rows] of [
    [32, 10],
    [40, 15],
    [48, 24],
    [120, 40],
  ]) {
    const f = fixture(t, { columns, rows });
    const show = () => {
      f.show(long, { placement: "full", focus: true }, [...items, long]);
      f.stage.status = () => path;
    };
    show();
    assert.match(f.lines()[0], / More {2}Close $/);
    const read = () => {
      let text = "";
      for (let screens = 0; screens < 12; screens++) {
        text += f.lines().join("").replace(/\s/g, "");
        f.terminal.input("\x1b[6~");
      }
      return text;
    };
    f.click(f.lines()[0].indexOf("More"), 0);
    if (/read all of it/.test(f.lines().join())) f.terminal.input("?");
    const text = read();
    assert.ok(text.includes("endofthetitle") && text.includes("end-of-the-path.md"), `${columns}×${rows}: ${text}`);
    f.terminal.input("\x1b");
    f.terminal.input("\x1b");
    show();
    const all = new Set();
    f.terminal.input("\x1bOP");
    for (let step = 0; step < 9; step++) {
      for (const [, name] of f
        .lines()
        .join("\n")
        .matchAll(/^[› ]\d? *([A-Z][\w ']+?) {2,}/gm))
        all.add(name);
      f.terminal.input("\x1b[B");
    }
    for (const name of ["Next", "Previous", "Fit", "Browser", "Close"])
      assert.ok(all.has(name), `${name}: ${[...all]}`);
    f.terminal.input("\x1bOP");
    assert.match(f.lines()[1], /^page0/, "the same key puts it away");
    f.terminal.input("\x1bOP");
    const row = f.lines().findIndex((line) => /Next/.test(line));
    f.click(5, row);
    assert.equal(f.viewer.item.key, "one", "a tap on a row does it");
    assert.match(f.lines()[1], /^one0/, "and closes the list");
    f.terminal.input("?");
    assert.match(f.lines().join("\n"), /─ More ─/, "a picture has no use for the question mark");
    f.viewer.close();
  }
});

test("More shows the whole name and path even when the page reports only its size", (t) => {
  const f = fixture(t, { columns: 200, rows: 40 });
  const name = "another-".repeat(12) + "final.html";
  const path = "/work/" + "project/".repeat(16) + name;
  const item = documentItem(path);
  f.show(item, { placement: "full", focus: true }, [item]);
  f.stage.status = () => "1200×700";
  const title = f.lines()[0];
  assert.ok(title.includes(name), title);
  assert.ok(title.includes("More"), title);
  f.click(title.indexOf("More"), 0);
  const read = f.lines().join("").replaceAll(/\s/g, "");
  assert.ok(read.includes(path) && read.includes("1200×700"), read);
});

test("an open More menu follows a theme change without losing its place", (t) => {
  const f = fixture(t, { columns: 40, rows: 10 });
  f.show(items[1], { placement: "full", focus: true });
  f.viewer.more();
  const menu = () => f.viewer.render(40).find((line) => strip(line).includes("─ More"));
  const dark = menu();
  f.scope.ctx.ui.theme = light;
  const changed = menu();
  assert.equal(strip(changed), strip(dark));
  assert.notEqual(changed, dark);
});

test("the arrows of the gallery can be tapped at every width", (t) => {
  for (const columns of [32, 40, 48, 60, 120]) {
    const f = fixture(t, { columns });
    f.show(items[1], { placement: "full", focus: true });
    for (const [sign, key] of [
      ["›", "three"],
      ["‹", "two"],
    ]) {
      const lines = f.lines();
      const y = lines.findIndex((line) => line.includes(sign));
      f.click(lines[y].indexOf(sign), y);
      assert.equal(f.viewer.item.key, key, `${sign} at ${columns}`);
    }
  }
});

test("a notice replaces the status for a while, without the control characters a page put in", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t);
  f.show();
  f.stage.host.notice("Saved to \x1b[2J/tmp/a\nb");
  assert.match(f.lines().at(-1), /│ Saved to \/tmp\/a b/);
  t.mock.timers.tick(4100);
  assert.match(f.lines().at(-1), /│ the status/);
  const file = `~/Downloads/${LETTERS.repeat(5)}/Quarterly figures (2).xlsx`;
  f.stage.host.notice(`Saved to ${file}`);
  const said = f
    .lines()
    .slice(-6)
    .map((line) => line.slice(81));
  assert.ok(
    said.join("").replace(/\s/g, "").includes(`Savedto${file}`.replace(/\s/g, "")),
    "a long one has rows of its own",
  );
  assert.match(said.at(-1), /the status .*Click to use the keys here/, "above what stands there always");
  t.mock.timers.tick(5000);
  assert.match(f.lines().slice(-6).join(), /Saved to/, "and more time");
  t.mock.timers.tick(10_000);
  assert.doesNotMatch(f.lines().join(), /Saved to/);
  const x = f.lines()[0].lastIndexOf("More");
  assert.notEqual(x, -1, "the last message is still a tap away");
  f.click(x, 0);
  assert.match(f.lines().join("\n"), /Last message: Saved to/);
  f.viewer.more();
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

test("a drag that began in the page ends in the page, wherever the button is let go", (t) => {
  const f = fixture(t);
  f.show(page, { placement: "side", focus: true }, [page]);
  const close = f.lines()[0].lastIndexOf("Close");
  const { stage } = f;
  for (const [x, y, inside, where] of [
    [close, 0, [close - 81, 0], "over a button of the title"],
    [140, 39, [59, 37], "over the line of help"],
    [20, 12, [0, 11], "in the chat"],
    [150, 20, [69, 19], "in the page"],
  ]) {
    stage.events.length = 0;
    f.send(0, 140, 10);
    f.send(32, 140, 11);
    f.send(32, x, y);
    f.send(0, x, y, "m");
    assert.deepEqual(
      stage.events,
      [
        ["press", 59, 9],
        ["drag", 59, 10],
        ["drag", ...inside],
        ["release", ...inside],
      ],
      where,
    );
  }
  assert.ok(f.viewer.isOpen, "no button was pressed");
  stage.events.length = 0;
  f.send(35, 140, 0);
  f.send(0, 140, 0);
  f.send(32, 140, 9);
  f.send(0, 140, 9, "m");
  assert.deepEqual(stage.events, [], "and a press on a bar is none of the page's");
  f.send(0, 140, 10);
  f.show(items[0], { placement: "side", focus: true });
  f.send(32, 140, 11);
  f.send(0, 140, 11, "m");
  assert.deepEqual(f.stage.events, [], "what is shown instead was never pressed");
  f.send(0, 140, 10);
  f.send(35, 140, 11);
  f.stage.events.length = 0;
  f.send(32, 140, 12);
  f.send(0, 140, 0);
  f.send(32, 140, 12);
  assert.deepEqual(f.stage.events, [], "a release nobody heard ends with the next move or press");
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
  assert.match(here, /Keys go to the page · Esc back to the chat · F1 more$/);
  assert.notEqual(lit, title);
});

test("a long path gives way to the hint on how to get out, and keeps the name of the file", (t) => {
  const f = fixture(t);
  f.show(page, undefined, [page]);
  f.lines();
  f.click(100, 12);
  f.stage.status = () => `~/${"projects/".repeat(12)}方案.docx`;
  assert.match(f.lines().at(-1), /│ ~\/projects.*….*projects\/方案\.docx +Esc back to the chat/);
});
