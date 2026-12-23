import assert from "node:assert/strict";
import { test } from "node:test";
import { pageInput } from "../../src/browser/page-keys.ts";
import { tui } from "../support/host.mjs";

const input = (data) => pageInput(tui, data);

test("typed characters reach a page as keys with the text they type", () => {
  assert.deepEqual(input("a"), {
    kind: "key",
    event: "down",
    key: "a",
    code: "KeyA",
    keyCode: 65,
    modifiers: 0,
    command: undefined,
    text: "a",
  });
  assert.deepEqual(input("!"), {
    kind: "key",
    event: "down",
    key: "!",
    code: "Digit1",
    keyCode: 49,
    modifiers: 0,
    command: undefined,
    text: "!",
  });
  assert.equal(input("?").code, "Slash");
  assert.equal(input("\r").text, "\r", "Enter submits a form");
  assert.deepEqual([input(" ").key, input(" ").code, input(" ").text], [" ", "Space", " "]);
  assert.deepEqual([input("\x1b[Z").key, input("\x1b[Z").modifiers, input("\x1b[Z").text], ["Tab", 8, undefined]);
});

test("composed, pasted and non-Latin text is inserted as text", () => {
  assert.deepEqual(input("你好"), { kind: "text", text: "你好" });
  assert.deepEqual(input("é"), { kind: "text", text: "é" });
  assert.deepEqual(input("\x1b[200~one\r\ntwo\x1b[201~"), { kind: "text", text: "one\ntwo" });
});

test("the Kitty protocol's releases, repeats and shifted keys keep their meaning", (t) => {
  const active = tui.isKittyProtocolActive();
  tui.setKittyProtocolActive(true);
  t.after(() => tui.setKittyProtocolActive(active));
  assert.equal(input("\x1b[97;1:3u").event, "up");
  assert.equal(input("\x1b[97;1:2u").event, "repeat");
  assert.deepEqual([input("\x1b[97;2u").key, input("\x1b[97;2u").modifiers, input("\x1b[97;2u").text], ["A", 8, "A"]);
  assert.equal(input("\x1b[1;1:3A").event, "up", "a game sees that an arrow was let go");
  assert.equal(input("\x1b[57441;2u"), undefined, "a modifier on its own types nothing");
});

test("chords carry their modifiers, type nothing and run the editing command the system would", () => {
  assert.deepEqual([input("\x01").modifiers, input("\x01").command, input("\x01").text], [2, "selectAll", undefined]);
  assert.equal(input("\x1b[122;9u").command, "undo");
  assert.equal(input("\x1b[122;6u").command, "redo");
  assert.equal(input("\x1b[1;3D").command, "moveWordLeft");
  assert.deepEqual([input("\x1b[43;5u").key, input("\x1b[43;5u").code], ["+", "Equal"]);
});
