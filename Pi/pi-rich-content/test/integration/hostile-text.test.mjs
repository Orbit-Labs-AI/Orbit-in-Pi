import assert from "node:assert/strict";
import { test } from "node:test";
import { plainText } from "../../src/kit/text.ts";
import { answered } from "../support/chat.mjs";
import { tui } from "../support/host.mjs";

/** The rows of an answer, in a chat without pictures. */
function chat(t) {
  const { adapter, drag, messages, rows, screen, terminal } = answered(t, "…", { pictures: false, columns: 70 });
  const [answer] = messages;
  const draw = (text) => {
    answer.updateContent({ ...answer.lastMessage, content: [{ type: "text", text }] });
    return answer.contentContainer.render(70);
  };
  const copy = () => {
    screen.renderNow(true);
    drag([0, 0], [terminal.columns - 1, rows().length - 1]);
    return screen.getActiveSelectionText();
  };
  return { adapter, answer, copy, draw };
}

const FENCE = "```";
const HTML_TABLE = (text) => "<table><tr><th>" + text + "</th></tr><tr><td>" + text + "</td></tr></table>";
/** Every place of an answer where text can stand. */
const PLACES = {
  "a paragraph": (text) => "one " + text + " two",
  "bold text": (text) => "**" + text + "** ~~" + text + "~~",
  "a title": (text) => "# " + text + "\n\n### " + text,
  "a list": (text) => "- " + text + "\n- [x] " + text,
  "a quote": (text) => "> " + text,
  "a table": (text) => "| " + text + " | b |\n|---|---|\n| " + text + " | c |",
  "a narrow table": (text) => "|" + (text + "|").repeat(20) + "\n|" + "-|".repeat(20) + "\n|" + "x|".repeat(20),
  "a link": (text) =>
    "[" + text + "](https://example.org) [x](<https://example.org/" + text + ">) [y](<dir/" + text + ">)",
  "an address": (text) => "<https://example.org/" + text + "> https://example.org/" + text,
  "a link that is refused": (text) => "[" + text + "](javascript:" + text + ")",
  "a link by name": (text) => "[x][name]\n\n[name]: https://example.org/" + text,
  "a picture": (text) => "![" + text + "](<" + text + ".png>)\n\nand ![" + text + "](https://example.org/a.png)",
  code: (text) => FENCE + "js " + text + "\n" + text + "\n" + FENCE + "\n\n`" + text + "`",
  "code of an unknown language": (text) => FENCE + text + "\nx\n" + FENCE,
  "a formula": (text) => "$x " + text + "$ and\n\n$$\\text{" + text + "}$$\n\n$$\\unknown{" + text + "}$$",
  "a letter of a formula": (text) => '$\\char"1B$ $$\\char"202E x$$ $\\unicode{x202e}$ ' + text,
  "an unfinished formula": (text) => "$$\\alpha " + text,
  "a diagram": (text) => FENCE + 'mermaid\nflowchart LR\nA["' + text + '"] --> B\n' + FENCE,
  "a broken diagram": (text) => FENCE + "mermaid\n" + text + "\n" + FENCE,
  HTML: (text) => "<div>" + text + "</div>\n\n<details><summary>" + text + "</summary></details>",
  "a table in HTML": HTML_TABLE,
  "code in HTML": (text) => '<pre><code class="language-' + text + '">' + text + "</code></pre>",
  "attributes in HTML": (text) => '<img src="' + text + '" alt="' + text + '">\n\n<p><a href="' + text + '">x</a></p>',
  "HTML within a line": (text) =>
    "x<sup>" + text + "</sup> <mark>" + text + '</mark> <a href="' + text + '">' + text + "</a>",
  "attributes within a line": (text) => 'x <img alt="' + text + '" src="a.png"> <b title="' + text + '">y</b>',
};
/** What a terminal does at each of these: colors, the clipboard, the bell, the order of letters, a new line, … */
const COMMANDS = [
  "\x1b[31mred\x1b[7m",
  "\x1b]52;c;ZXZpbA==\x07x",
  "\x1b]8;;file:///evil\x1b\\x",
  "\x1b]5379;0\x07x",
  "\x1b[2Jx",
  "a\x07b",
  "a\u202eb",
  "a\u2067b",
  "a\u2028b",
  "a\x9b31mb",
  "a\x08b",
];
const CONTROL = /[\x00-\x09\x0b-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/;
const SEQUENCE = /\x1b(?:\[[\d;]*m|\][^\x07\x1b]*(?:\x07|\x1b\\))/g;
const written = (as) => (text) => text.replace(new RegExp(CONTROL, "g"), as);
const WAYS = {
  "as it is": (text) => text,
  "as references": written((letter) => "&#" + letter.charCodeAt(0) + ";"),
  "as references of references": written((letter) => "&amp;#x" + letter.charCodeAt(0).toString(16) + ";"),
  "in percent": written((letter) => encodeURIComponent(letter)),
  "as codes of a diagram": written((letter) => "#" + letter.charCodeAt(0) + ";"),
};

test("text of an answer gives the terminal no commands, wherever it stands and however it is written", async (t) => {
  const { draw } = chat(t);
  for (const [place, put] of Object.entries(PLACES))
    await t.test(place, () => {
      const usual = new Set(
        ["safe", "a b", "a\nb"].flatMap((text) => draw(put(text)).join("\n").match(SEQUENCE) ?? []),
      );
      for (const [way, write] of Object.entries(WAYS))
        for (const command of COMMANDS) {
          const rows = draw(put(write(command))).join("\n");
          const others = rows.replace(SEQUENCE, (found) =>
            usual.has(found) || /^\x1b\]8;;(?!file:\/\/\/evil)[\x21-\x7e]*\x1b\\$/.test(found) ? "" : found,
          );
          assert.doesNotMatch(others.replaceAll("\n", ""), CONTROL, way + ": " + JSON.stringify(command));
        }
    });
});

test("every character that the kit takes out of a text is taken out of an answer", (t) => {
  const { draw } = chat(t);
  for (let code = 0; code < 0x10000; code++) {
    const letter = String.fromCharCode(code);
    const plain = plainText(letter);
    if (plain === letter) continue;
    const rows = draw("a" + letter + "b").map((row) => tui.stripTerminalSequences(row).trim());
    assert.deepEqual(rows.filter(Boolean), plain ? ["a", "b"] : ["ab"], "U+" + code.toString(16));
  }
});

test("Hebrew, Arabic, their marks and emoji stay as they are", (t) => {
  const { draw } = chat(t);
  const text = "שלום \u200f(א)\u200f, اَلْعَرَبِيَّةُ \u061c1, a\u200eb, 👩🏿‍🚀 🏳️‍🌈 e\u0301 Z\u200bW";
  for (const source of [text, text.replace(/[\u061c\u200e\u200f]/g, (mark) => "&#" + mark.charCodeAt(0) + ";")])
    assert.equal(
      draw(source)
        .map((row) => tui.stripTerminalSequences(row).trim())
        .join(""),
      text,
    );
});

test("a message keeps what it says, and what others add to it keeps its style", (t) => {
  const { adapter } = chat(t);
  const source = "\x1b[31mtext\x1b[39m";
  const context = { messageType: "assistant", isStreaming: false };
  const component = new tui.Markdown(source, 0, 0, {}, undefined, {
    transform: (text, availableWidth) =>
      adapter.transform(text, { ...context, availableWidth }) + " \x1b[32madded\x1b[39m",
  });
  const { options } = component;
  assert.equal(component.render(40)[0].trimEnd(), "text \x1b[32madded\x1b[39m");
  assert.equal(component.text, source);
  assert.equal(component.options, options);
});

test("code is copied as it is drawn, without commands and with its tabs", (t) => {
  const { copy, draw } = chat(t);
  draw(FENCE + "sh\n\x1b[31m\techo\t'a\u202eb'\x07\n" + FENCE);
  assert.equal(copy().trim(), "echo\t'ab'");
});
