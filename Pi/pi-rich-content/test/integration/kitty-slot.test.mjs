import assert from "node:assert/strict";
import { test } from "node:test";
import { CopyRoles } from "../../src/markdown/selection.ts";
import { KittySlot } from "../../src/terminal/kitty-slot.ts";
import { placeholderRows } from "../../src/terminal/kitty-wire.ts";
import { imageIdAt, markCell } from "../../src/terminal/kitty.ts";
import { tui } from "../support/host.mjs";
import { deletions, PLACEHOLDER, PNG, settle, Terminal, uploads } from "../support/viewer.mjs";

test("every frame of a page lands in the same cells, at once and past the observers of other pictures", (t) => {
  const terminal = new Terminal(),
    observed = [];
  const write = terminal.write;
  terminal.write = (text) => {
    observed.push(text);
    write.call(terminal, text);
  };
  const slot = new KittySlot(terminal);
  t.after(() => slot.dispose());
  const cells = slot.cells(10, 3);
  assert.equal(typeof slot.frame(PNG, 10, 3), "number");
  slot.frame(PNG, 10, 3);
  assert.deepEqual(uploads(terminal.writes), [slot.id, slot.id]);
  assert.ok(
    terminal.writes.every((text) => text.startsWith("\x1b[?2026h") && text.endsWith("\x1b[?2026l")),
    "a frame never shows half drawn",
  );
  assert.deepEqual(observed, [], "megabytes of frames are not read by anyone else");
  assert.deepEqual(slot.cells(10, 3), cells);
  assert.ok(cells.every((row) => tui.visibleWidth(row) === 10));
});

test("a picture the terminal lost is sent again after that frame, and rows that place it change", async (t) => {
  const terminal = new Terminal();
  let lost = 0;
  const slot = new KittySlot(terminal, () => {
    lost++;
  });
  t.after(() => slot.dispose());
  slot.keep(PNG);
  const spot = { columns: 5, rows: 2, x: 0, y: 0, width: 1, height: 1 };
  const before = slot.place(spot);
  assert.match(before, new RegExp(`^\x1b_Ga=p,[^;]*i=${slot.id},[^;]*c=5,r=2,x=0,y=0,w=1,h=1\x1b\\\\$`));
  terminal.write("an ordinary frame");
  await settle();
  assert.equal(lost, 0);
  for (const clearing of ["\x1b[2J", "\x1b[?1049h", "\x1b_Ga=d,d=A,q=2\x1b\\"]) {
    terminal.writes.length = 0;
    const last = slot.place(spot);
    terminal.write(clearing);
    await settle();
    assert.equal(terminal.writes.length, 2);
    assert.match(terminal.writes[1], new RegExp(`a=t,f=100,q=2,i=${slot.id},`));
    assert.notEqual(slot.place(spot), last);
  }
  assert.equal(lost, 3);
});

test("a closed picture is deleted once, sends nothing more and gives the terminal back", async () => {
  const terminal = new Terminal(),
    slot = new KittySlot(terminal);
  slot.frame(PNG, 1, 1);
  slot.dispose();
  slot.dispose();
  assert.deepEqual(deletions(terminal.writes), [slot.id]);
  terminal.write("\x1b[2J");
  slot.frame(PNG, 1, 1);
  await settle();
  assert.equal(uploads(terminal.writes).length, 1);
  assert.equal(terminal.write, Terminal.prototype.write);
});

test("clicks and copying distinguish placements with identical low color bytes", () => {
  const roles = new CopyRoles(tui);
  const first = 22,
    other = first + 0x1000000;
  roles.formula(first, "first", false);
  roles.formula(other, "other", false);
  const [line] = placeholderRows(first, 2, 1);
  assert.equal(roles.text([{ line, text: tui.stripTerminalSequences(line), start: 0, end: 2 }]), "$first$");
  assert.equal(imageIdAt(placeholderRows(other, 2, 1)[0]), other);
});

test("cells can be told apart by placement and marked for the text cursor", (t) => {
  const slot = new KittySlot(new Terminal());
  t.after(() => slot.dispose());
  const [row] = slot.cells(6, 1),
    color = slot.id;
  const line = `  wide 界 ${row} after`,
    at = tui.visibleWidth("  wide 界 ");
  assert.equal(imageIdAt(row), color);
  for (const [column, expected] of [
    [0, undefined],
    [at - 1, undefined],
    [at, color],
    [at + 5, color],
    [at + 6, undefined],
  ]) {
    assert.equal(
      imageIdAt(line, column, (text) => tui.visibleWidth(tui.stripTerminalSequences(text))),
      expected,
      String(column),
    );
  }
  const marked = markCell(row, 3, "|");
  assert.equal(marked.split("|")[0].split(PLACEHOLDER).length - 1, 3);
  assert.equal(marked.replace("|", ""), row);
  assert.equal(markCell(row, 60, "|"), row);
});
