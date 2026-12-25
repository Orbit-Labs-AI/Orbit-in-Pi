import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { test } from "node:test";
import { setEnv } from "../../../../scripts/pi/testkit/files.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { CopyRoles } from "../../src/markdown/selection.ts";
import { KittySlot } from "../../src/terminal/kitty-slot.ts";
import { placeholderRows } from "../../src/terminal/kitty-wire.ts";
import { imageIdAt, markCell } from "../../src/terminal/kitty.ts";
import { tui } from "../support/host.mjs";
import { deletions, PLACEHOLDER, PNG, settle, Terminal, uploads } from "../support/viewer.mjs";
import { noisePng } from "../support/visual-fixtures.mjs";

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

function localFrame(t, remote) {
  setEnv(t, {
    TMUX: remote === "TMUX" ? "session" : undefined,
    SSH_TTY: undefined,
    SSH_CLIENT: undefined,
    SSH_CONNECTION: remote === "SSH_CONNECTION" ? "remote" : undefined,
  });
  const terminal = new Terminal();
  const input = {
    addInputListener(listener) {
      input.listen = listener;
      return () => {
        input.listen = undefined;
      };
    },
  };
  const slot = new KittySlot(terminal, undefined, input);
  t.after(() => slot.dispose());
  const answer = (value, id = slot.id) => input.listen?.(`\x1b_Gi=${id};${value}\x1b\\`);
  const query = async () => {
    const probe = await until(() => terminal.writes.find((s) => s.includes("a=q,")), "the file probe");
    return Buffer.from(probe.match(/,t=f;([^\x1b]+)/)[1], "base64").toString();
  };
  return { input, slot, query, answer, writes: terminal.writes };
}

test("a local terminal receives a single private file, and each receipt lets only the newest frame overwrite it", async (t) => {
  const { input, slot, query, answer, writes } = localFrame(t);
  const file = await query();
  assert.equal(statSync(file).mode & 0o077, 0);
  assert.equal(input.listen("x"), undefined);
  assert.equal(answer("OK", 0), undefined);
  assert.deepEqual(answer("OK"), { consume: true });
  const first = noisePng(160, 120),
    last = noisePng(180, 120);
  const frame = (bytes) => slot.frame(bytes.toString("base64"), 16, 6);
  frame(first);
  frame(noisePng(170, 120));
  frame(last);
  assert.deepEqual(uploads(writes), [slot.id]);
  assert.match(writes.at(-1), /,q=0,t=f;/, "the terminal was asked to acknowledge the file");
  assert.doesNotMatch(writes.at(-1), /,q=2,/);
  assert.deepEqual(readFileSync(file), first);
  answer("OK");
  assert.deepEqual(uploads(writes), [slot.id, slot.id]);
  assert.deepEqual(readFileSync(file), last);
  assert.ok(writes.every((wire) => wire.includes(",t=f;") && Buffer.byteLength(wire) < 1024));
  frame(first);
  slot.dispose();
  assert.ok(existsSync(file), "the last transmitted picture is still being read");
  assert.deepEqual(answer("OK"), { consume: true });
  await until(() => !existsSync(file), "file released after the receipt");
  assert.equal(input.listen, undefined);
  assert.deepEqual(uploads(writes), [slot.id, slot.id], "a closed slot drops its queued replacement");
});

test("refused and failed file reads fall back to inline pixels without losing the latest frame", async (t) => {
  for (const accepted of [false, true]) {
    const { slot, query, answer, writes } = localFrame(t);
    const file = await query();
    if (accepted) {
      answer("OK");
      slot.frame(noisePng().toString("base64"), 10, 3);
      slot.frame(PNG, 10, 3);
    }
    assert.deepEqual(
      answer("ENOENT: 没有那个文件或目录"),
      { consume: true },
      "localized errors stay out of the editor",
    );
    if (!accepted) slot.frame(PNG, 10, 3);
    await settle();
    assert.ok(writes.at(-1).includes(";" + PNG));
    await until(() => !existsSync(file), "unusable file released");
    slot.frame(PNG, 10, 3);
    assert.ok(writes.at(-1).includes(";" + PNG));
  }
});

test("a terminal that stops replying after the probe gets the newest frame inline", async (t) => {
  const { slot, query, answer, writes } = localFrame(t);
  const file = await query();
  answer("OK");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  slot.frame(noisePng(32, 24).toString("base64"), 10, 3);
  slot.frame(PNG, 10, 3);
  t.mock.timers.tick(1000);
  t.mock.timers.reset();
  await settle();
  assert.ok(writes.at(-1).includes(";" + PNG));
  await until(() => !existsSync(file), "timed out transfer released");
});

for (const connection of ["SSH_CONNECTION", "TMUX"])
  test(`${connection}: a remote terminal never sees a local path or a file query`, (t) => {
    const { slot, input, writes } = localFrame(t, connection);
    slot.frame(PNG, 10, 3);
    assert.equal(input.listen, undefined);
    assert.equal(writes.length, 1);
    assert.ok(writes[0].includes(";" + PNG));
  });

test("a clean exit with an unanswered transfer leaves no screenshot", (t) => {
  const slot = new URL("../../src/terminal/kitty-slot.ts", import.meta.url);
  setEnv(t, { TMUX: undefined, SSH_CONNECTION: undefined, SSH_CLIENT: undefined, SSH_TTY: undefined });
  const source = `import {KittySlot} from "${slot.href}";
    let listen;
    const terminal = {write(text) {
      if (text.includes("a=q,")) queueMicrotask(()=>{
        listen("\\x1b_Gi="+slot.id+";OK\\x1b\\\\");
        slot.frame("${PNG}",1,1);
        slot.dispose();
      });
      if (text.includes("a=T,")) console.log(Buffer.from(text.split(";")[1].split("\\x1b")[0],"base64").toString());
    }};
    const slot = new KittySlot(terminal,undefined,{addInputListener(fn){listen=fn;return ()=>{};}});
  `;
  const path = execFileSync(process.execPath, ["--input-type=module", "-e", source], {
    timeout: 5000,
    encoding: "utf8",
  }).trim();
  assert.match(path, /frame\.png$/);
  assert.equal(existsSync(path), false);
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
    assert.match(terminal.writes[1], new RegExp(`a=t,f=100,i=${slot.id},q=2,`));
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
  roles.formula(first, "$first$", false);
  roles.formula(other, "$other$", false);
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
