import assert from "node:assert/strict";
import { test } from "node:test";
import { fixture } from "../support/field.mjs";
import { tui } from "../support/host.mjs";
import { randomly } from "../support/random.mjs";

const WIDE = 4000;
const CURSOR = /\x1b_pi:c\x07\x1b_pi:fc\x07(.*?)\x1b_pi:\/fc\x07/;
const plain = (rows) => rows.map((row) => tui.stripTerminalSequences(row).trimEnd());
/** Spaces at the end of a line cannot be seen. */
const visible = (text) => text.replace(/ +$/gm, "").trim();

/** Everything one can read in a field, without asking the editor for its text. */
function reader(f) {
  const { editor } = f;
  editor.tui.terminal.rows = WIDE;
  /** Rows of the field at a width, with the cursor at a place, rendered or as source. */
  const rowsAt = (width, [line, col], rendered) => {
    const { cursorCol, cursorLine } = editor.state;
    const last = editor.lastWidth;
    const sticky = editor.preferredVisualCol;
    f.rendered = rendered;
    f.place(line, col);
    const rows = editor.render(width).slice(1, -1);
    f.rendered = true;
    f.place(cursorLine, cursorCol);
    editor.render(last + 1);
    editor.preferredVisualCol = sticky;
    return rows;
  };
  const here = () => [editor.state.cursorLine, editor.state.cursorCol];
  return {
    /** The draft as it stands there: its source, with the cursor out of the way so that nothing is offered. */
    text: () => plain(rowsAt(WIDE, [0, 0], false)).join("\n"),
    /** The same as it is rendered. */
    rendered: () => plain(rowsAt(WIDE, [0, 0], true)).join("\n"),
    /** The marks before the cursor and the signs behind it that are not in the text, as they show at a width. */
    offered(width) {
      const [line, col] = here();
      const source = rowsAt(WIDE, [line, col], false).find((row) => CURSOR.test(row));
      const [, marker = ""] = /^\x1b\[90m(.*?)\x1b\[39m\x1b_pi:c/.exec(source) ?? [];
      const row = editor.render(width).find((each) => CURSOR.test(each));
      const [, under, behind] = row.split(CURSOR);
      const atEnd = line === editor.state.lines.length - 1 && col === editor.state.lines[line].length;
      // At the end of the draft the cursor covers nothing, and all that stands beside it is dim: nothing looks like text.
      if (atEnd) assert.match(under + behind, /^ (?:\x1b\[90m[^\x1b]+\x1b\[39m)? *$/);
      return { marker, closing: atEnd ? tui.stripTerminalSequences(behind).trim() : "" };
    },
  };
}

const MOVES = {
  Left: "Left",
  Up: "Up",
  Down: "Down",
  Home: "Home",
  "word left": "\x1b[1;3D",
  "page up": "\x1b[5~",
  "page down": "\x1b[6~",
};
const ENDS = { End: "End", "word right": "\x1b[1;3C" };
const CUTS = { "word back": "\x17", "to the start": "\x15", "to the end": "\x0b", delete: "\x1b[3~", undo: "Undo" };
const SIGNS = [..."()[]{}`$\\*_>#-+.,!", " ", " ", " "];
const STARTS = ["- ", "* ", "1. ", "7) ", "> ", "# ", "- [ ] ", "```\n", "---", "  ", "$\\fra", "\\alp"];

const letters = (text) => text.replace(/[^a-z\u4e00-\u9fff]/g, "");
/** Numbers too long for the count of a list, unless they are the marker of an item themselves. */
const numbers = (text) => (text.match(/\d{3,}(?![\d.)])/g) ?? []).sort().join();
/** Whether a text brings a marker of its own, so that none is put before it. */
const OWN = /^(?:\s|>|[-*+] |\d+[.)] |#+ |-{3}|\*{3}|`{3})/;

/** One person at one field, who writes and sends prompt after prompt. */
class Writer {
  constructor(t, seed) {
    this.f = fixture(t);
    this.random = randomly(seed);
    this.reader = reader(this.f);
    this.sent = [];
    this.f.editor.onSubmit = (value) => this.submitted(value);
    this.f.editor.onAction("app.message.followUp", () => {
      this.submitted(this.f.editor.getExpandedText().trim());
      this.f.editor.setText("");
    });
    this.next();
  }

  next() {
    this.width = this.random.pick([12, 20, 41, 81]);
    this.keys = [];
    this.f.editor.render(this.width);
  }

  submitted(value) {
    this.received = value;
    this.f.editor.addToHistory(value);
  }

  /** Presses a key and gives the text before and after, and what was offered at the cursor. */
  press(name, ...input) {
    const before = this.reader.text();
    const offered = this.reader.offered(this.width);
    const { line, col } = this.f.editor.getCursor();
    this.keys.push(name);
    this.f.press(...input);
    const after = this.reader.text();
    const lines = before.split("\n");
    // What the field pads is not known here, so the cursor counts as behind the last letter of its line at most.
    const at = lines.slice(0, line).reduce((sum, text) => sum + text.length + 1, 0) + Math.min(col, lines[line].length);
    return { before, after, offered, line, col, at, where: `${this.keys.join(" · ")} at width ${this.width}` };
  }

  type(character) {
    const { after, at, before, col, line, offered, where } = this.press(JSON.stringify(character), character);
    const lines = before.split("\n");
    if (!/[a-z\d\u4e00-\u9fff]/.test(character)) {
      assert.equal(letters(after), letters(before), `a sign takes no word away: ${where}`);
    } else if (offered.marker) {
      assert.equal(after.split("\n")[line], offered.marker + character, `it stands behind the marker: ${where}`);
      assert.equal(after.split("\n").length, lines.length, `every line is still there: ${where}`);
    } else if (col <= lines[line].length)
      assert.equal(after, before.slice(0, at) + character + before.slice(at), `it is there, and only it: ${where}`);
    else assert.ok(after.split("\n")[line].endsWith(character), where);
  }

  paste(text) {
    const { after, at, before, col, line, offered, where } = this.press(
      `paste ${JSON.stringify(text)}`,
      `\x1b[200~${text}\x1b[201~`,
    );
    const count = text.split("\n").length;
    const label = /\[paste #\d+ \+\d+ lines\]/;
    if (count > 10) assert.match(after, label);
    const shown = count > 10 ? label.exec(after.slice(at))?.[0] : text;
    const marker = offered.marker && !OWN.test(text) ? offered.marker : "";
    if (offered.marker) assert.ok(after.split("\n")[line].startsWith((marker + shown).split("\n")[0].trimEnd()), where);
    else if (col <= before.split("\n")[line].length)
      assert.equal(visible(after), visible(before.slice(0, at) + shown + before.slice(at)), `as it is: ${where}`);
  }

  /** A key that changes the structure keeps every word. */
  restructure(name) {
    const { after, at, before, col, line, offered, where } = this.press(name, name);
    if (name === "Newline") {
      const now = [this.f.editor.getCursor(), this.reader.offered(this.width)];
      assert.notDeepEqual([after, now], [before, [{ line, col }, offered]], `a new line does something: ${where}`);
    }
    // Tab may complete a command instead.
    const completes = name === "Tab" && /\\[a-z]+$/.test(before.slice(0, at)) && after !== before;
    if (
      completes &&
      /^[a-z]+(?:\{\})*$/.test(after.slice(at, before.length - at === 0 ? undefined : at - before.length))
    )
      return;
    assert.equal(letters(after), letters(before), `no word is lost: ${where}`);
    if (!/\d\n?\d/.test(after)) assert.equal(numbers(after), numbers(before), `no number is lost: ${where}`);
  }

  move(name) {
    const browsing = this.f.editor.historyIndex >= 0;
    const { after, before, where } = this.press(name, MOVES[name]);
    if (browsing || this.f.editor.historyIndex >= 0) return;
    assert.equal(after, before, `moving changes nothing: ${where}`);
  }

  /** Right and to the end: the only ways to take over closing signs, and only those one sees. */
  reach(name) {
    const { after, before, offered, where } = this.press(name, ENDS[name] ?? "Right");
    const taken = name in ENDS ? offered.closing : offered.closing.slice(0, 1);
    // Spaces before the cursor cannot be seen until something stands behind them.
    const [now, expected] = [after, before + taken].map((text) => text.replaceAll(" ", ""));
    assert.equal(now.trim(), expected.trim(), `what showed is taken over, and only that: ${where}`);
  }

  click() {
    const { below } = this.random;
    const { after, before, where } = this.press("click");
    const height = this.f.editor.renderedVisibleLineCount;
    const event = { type: "click", button: "left", width: this.width, height: height + 2 };
    this.f.editor.handleMouse({ ...event, x: below(this.width), y: 1 + below(height) });
    assert.equal(this.reader.text(), before, where);
    assert.equal(after, before);
  }

  send(key) {
    const { col, line } = this.f.editor.getCursor();
    // In Pi a backslash makes a new line of the Enter behind it.
    if (key === "Enter" && this.reader.text().split("\n")[line][col - 1] === "\\") return;
    const shown = this.f.editor.expandPasteMarkers(this.reader.text());
    const rendered = this.reader.rendered();
    if (!/[$\\]/.test(shown) && !/\[paste/.test(rendered))
      assert.equal(
        letters(rendered.replaceAll("── code ", "")),
        letters(shown),
        `all words show: ${this.keys.join(" · ")}`,
      );
    this.received = undefined;
    const { where } = this.press(key, key);
    // An empty prompt is not sent.
    assert.equal(visible(this.received ?? ""), visible(shown), `what showed is what is sent: ${where}`);
    assert.equal(this.reader.text(), "", where);
    assert.deepEqual(this.reader.offered(this.width), { marker: "", closing: "" }, `nothing is left: ${where}`);
    if (shown.trim()) this.sent.push(shown);
    this.next();
  }

  /** Anything a person does, the usual things more often. */
  step() {
    const { below, pick } = this.random;
    const word = () => pick([`w${"abcdefgh"[below(8)]}`, String(100 + below(900)), "中文", "x"]);
    const text = () => {
      for (const character of pick([word(), word(), pick(SIGNS), pick(SIGNS), pick(STARTS)]))
        if (character === "\n") this.restructure("Newline");
        else this.type(character);
    };
    const list = (count) => Array.from({ length: count }, (_, index) => `- p${"abcdefgh"[index % 8]}`).join("\n");
    // Pi puts a space before a path.
    const earlier = this.sent.slice(-2).filter((text) => !/^[/~.]/.test(text));
    const pasted = () => pick(["word", "two\nlines", "## Next", list(2), list(11), "(", "$\\frac{}{}$", ...earlier]);
    const [action] = [
      [24, text],
      [14, () => this.restructure("Newline")],
      [4, () => this.restructure("Tab")],
      [3, () => this.restructure("Shift+Tab")],
      [4, () => this.press("Backspace", "Backspace")],
      [7, () => this.move(pick(Object.keys(MOVES)))],
      [4, () => this.reach(pick(["Right", ...Object.keys(ENDS)]))],
      [4, () => this.paste(pasted())],
      [3, () => ((cut) => this.press(cut, CUTS[cut]))(pick(Object.keys(CUTS)))],
      [2, () => this.press("yank", "\x19")],
      [1, () => this.click()],
      [3, () => this.send(pick(["Enter", "Enter", "Alt+Enter"]))],
    ]
      .flatMap(([weight, act]) => Array(weight).fill(act))
      .slice(below(73));
    action();
  }
}

for (const seed of [1, 2, 3, 4])
  test(`what the field shows is what is sent, whatever one types, moves, pastes and undoes (seed ${seed})`, (t) => {
    const writer = new Writer(t, seed);
    while (writer.sent.length < 40) writer.step();
  });
