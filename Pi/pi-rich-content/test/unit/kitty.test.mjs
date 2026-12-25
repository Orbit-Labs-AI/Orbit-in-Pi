import assert from "node:assert/strict";
import { test } from "node:test";
import {
  foldedRows,
  imageIdAt,
  imagesIn,
  placeholderRows,
  placements,
  unfolded,
} from "../../src/terminal/kitty-wire.ts";
import { KittyTransport, placeholderSupport } from "../../src/terminal/kitty.ts";
import { tui } from "../support/host.mjs";

const enabled = { enabled: () => true };
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

test("kitty virtual images use the canonical placeholder and diacritic encoding", async () => {
  const writes = [];
  const transport = new KittyTransport({ ...enabled, write: (text) => writes.push(text) });
  const id = transport.id("formula:x");
  assert.ok(id > 0 && id <= 0xffffffff);
  assert.equal(transport.id("formula:x"), id, "IDs are deterministic");
  assert.ok(transport.transmit(id, PNG, 3, 2));
  await Promise.resolve();
  const rows = transport.placeholders(id, 3, 2);
  assert.equal(rows.length, 2);
  assert.equal(writes.length, 1);
  assert.match(writes[0], /^\x1b_Ga=T,f=100,q=2,U=1,C=1,i=\d+,c=3,r=2/);
  assert.ok(!writes[0].includes("\n"));
  for (const row of rows) {
    assert.match(row, /^\x1b\[38;2;\d+;\d+;\d+m/);
    assert.doesNotMatch(row, /\x1b\[58;/);
    assert.ok(row.endsWith("\x1b[39m"));
    const cells = [...row.matchAll(/\u{10eeee}([\u0300-\u036f])/gu)];
    assert.equal(cells.length, 3);
  }
  assert.equal([...rows[0].matchAll(/\u{10eeee}/gu)].length, 3);
  assert.equal(transport.status().images, 1);
  transport.dispose();
});

test("a picture is one character of its width while Pi lays out a text, and then its cells", () => {
  for (let high = 0; high < 256; high += 15)
    for (const [columns, rows] of [
      [1, 1],
      [2, 32],
      [40, 3],
      [200, 1],
    ]) {
      const id = high * 0x1000000 + 0x02080a;
      const folded = foldedRows(id, columns, rows);
      assert.deepEqual(folded.map(unfolded), placeholderRows(id, columns, rows));
      for (const row of folded) {
        const [before, line] = tui.wrapTextWithAnsi(`a (${row}) b`, columns + 1);
        assert.equal(before, "a", "Pi takes it for a letter of its word");
        assert.ok(line.startsWith(`(${row.replace("\x1b[39m", "")}`));
        assert.equal(tui.visibleWidth(line), columns + 1);
      }
    }
  const cells = placeholderRows(7, 3, 1)[0];
  assert.equal(unfolded(cells), cells, "cells stay as they are");
});

test("a picture is found behind a line break within bold text and a link", () => {
  const id = 0x05060708;
  const text = `\x1b[1m${tui.hyperlink(`before${foldedRows(id, 4, 1)[0]}after`, "https://example.com")}\x1b[22m`;
  const [first, second] = tui.wrapTextWithAnsi(text, 8).map(unfolded);
  assert.equal(imagesIn(first).size, 0);
  assert.deepEqual([...imagesIn(second)], [id]);
  assert.deepEqual(
    [...placements(second)].map((placed) => [placed.id, placed.row, tui.visibleWidth(second.slice(0, placed.at))]),
    [[id, 0, 0]],
  );
  assert.equal(imageIdAt(second, 3, tui.visibleWidth), id);
  assert.equal(imageIdAt(second, 4, tui.visibleWidth), undefined);
});

test("large payloads are chunked and repeated transmissions are suppressed", async () => {
  const writes = [];
  const transport = new KittyTransport({ ...enabled, write: (text) => writes.push(text) });
  const data = Buffer.concat([Buffer.from(PNG, "base64"), Buffer.alloc(9000)]).toString("base64");
  const id = transport.id("large");
  assert.ok(transport.transmit(id, data, 4, 1));
  assert.ok(transport.transmit(id, data, 4, 1));
  await Promise.resolve();
  assert.equal(writes.length, 1, "one formula is transmitted once");
  assert.ok(writes[0].includes(",m=1;"));
  assert.ok(writes[0].includes("\x1b_Gm=0"));
  const chunks = [...writes[0].matchAll(/\x1b_G[^;]*;([^\x1b]*)\x1b\\/g)].map((match) => match[1]);
  assert.equal(chunks.join(""), data);
  assert.equal(transport.transmit(id, data, 5, 1), false, "geometry cannot silently change");
  transport.reset();
  assert.ok(writes.at(-1).includes(`a=d,d=I,i=${id}`), "reset frees terminal-side data");
  assert.ok(transport.transmit(id, data, 4, 1));
  await Promise.resolve();
  assert.equal(writes.filter((text) => text.includes("a=T")).length, 2);
  transport.dispose();
});

test("retain deletes only the images whose cells are gone, after the frame, and frees their budget", async () => {
  const writes = [];
  const transport = new KittyTransport({ ...enabled, write: (text) => writes.push(text) });
  const [kept, gone] = ["kept", "gone"].map((name) => transport.id(name));
  for (const id of [kept, gone]) assert.ok(transport.transmit(id, PNG, 2, 1));
  await Promise.resolve();
  writes.length = 0;
  transport.retain(["prose", `before ${transport.placeholders(kept, 2, 1)[0]} after`]);
  assert.deepEqual(writes, [], "the frame being drawn is written first");
  assert.equal(transport.status().images, 1);
  await Promise.resolve();
  assert.deepEqual(writes, [`\x1b_Ga=d,d=I,i=${gone},q=2\x1b\\`]);
  transport.retain([transport.placeholders(kept, 2, 1)[0]]);
  await Promise.resolve();
  assert.equal(writes.length, 1, "an unchanged field writes nothing");
  assert.ok(transport.transmit(gone, PNG, 2, 1), "a formula that comes back is sent again");
  await Promise.resolve();
  assert.match(writes.at(-1), new RegExp(`a=T.*i=${gone},`));
  transport.dispose();
});

test("transports can leave a shared terminal in any order without leaving a stale writer", () => {
  const writes = [];
  const terminal = {
    write(text) {
      writes.push(text);
    },
  };
  const original = terminal.write;
  const lower = new KittyTransport(enabled),
    upper = new KittyTransport(enabled);
  lower.attach(terminal);
  upper.attach(terminal);
  lower.dispose();
  const id = upper.id("still here");
  assert.ok(upper.transmit(id, PNG, 1, 1));
  terminal.write(upper.placeholders(id, 1, 1)[0]);
  assert.match(writes[0], /a=T/);
  upper.dispose();
  assert.equal(terminal.write, original);
});

test("a window dragged through many widths never uses up the numbers of images", () => {
  const transport = new KittyTransport({ ...enabled, write() {} });
  const kept = transport.id("inline");
  transport.transmit(kept, PNG, 3, 1);
  for (let width = 0; width < 140; width++) {
    for (let formula = 0; formula < 500; formula++)
      assert.ok(transport.id(`${formula}@${width}`), `no number at width ${width}`);
    assert.equal(transport.id("inline"), kept);
    assert.ok(transport.placed(kept), "an image that is still used keeps its number");
    transport.renew();
  }
  transport.dispose();
});

test("requests that never sent an image cannot exhaust the image IDs of a long session", async () => {
  const writes = [];
  const transport = new KittyTransport({ ...enabled, write: (text) => writes.push(text) });
  const retained = transport.id("already drawn");
  assert.ok(transport.transmit(retained, PNG, 3, 1));
  for (let i = 0; i < 65536; i++) transport.id(`pending-${i}`);
  const newest = transport.id("latest answer");
  assert.ok(newest > 0);
  assert.ok(transport.transmit(newest, PNG, 1, 1));
  assert.equal(transport.id("already drawn"), retained);
  assert.deepEqual(transport.placed(retained), { columns: 3, rows: 1 });
  await Promise.resolve();
  assert.equal(writes.length, 2);
  transport.dispose();
});

test("dispose deletes transmitted image data and rejects later work", async () => {
  const writes = [];
  const transport = new KittyTransport({ ...enabled, write: (text) => writes.push(text) });
  const id = transport.id("cleanup");
  transport.transmit(id, PNG, 1, 1);
  await Promise.resolve();
  transport.dispose();
  assert.ok(writes.at(-1).includes(`a=d,d=I,i=${id}`));
  assert.equal(transport.transmit(id, "AA==", 1, 1), false);
  assert.equal(transport.placeholders(id, 1, 1), undefined);
  transport.dispose();
});

test("invalid or oversized geometry and payloads never reach the terminal", async () => {
  const writes = [];
  const transport = new KittyTransport({ ...enabled, write: (text) => writes.push(text) });
  const id = transport.id("invalid");
  for (const [columns, rows] of [
    [0, 1],
    [298, 1],
    [1, 298],
    [1.5, 1],
    [NaN, 1],
  ]) {
    assert.equal(transport.transmit(id, "AA==", columns, rows), false);
    assert.equal(transport.placeholders(id, columns, rows), undefined);
  }
  assert.equal(transport.transmit(id, "not base64!", 1, 1), false);
  assert.equal(transport.transmit(id, "A".repeat(12_000_001), 1, 1), false);
  await Promise.resolve();
  assert.deepEqual(writes, []);
  const disabled = new KittyTransport({ enabled: () => false, write: (text) => writes.push(text) });
  assert.equal(disabled.transmit(disabled.id("x"), "AA==", 1, 1), false);
  assert.deepEqual(writes, []);
});

test("placeholder support is limited to direct Kitty, Ghostty and Rex sessions", () => {
  assert.equal(placeholderSupport({ TERM_PROGRAM: "Ghostty" }, "kitty"), true);
  assert.equal(placeholderSupport({ TERM_PROGRAM: "kitty", TERM: "xterm-kitty" }, "kitty"), true);
  assert.equal(placeholderSupport({ TERM_PROGRAM: "rex", TERM: "xterm-rex" }, "kitty"), true);
  assert.equal(placeholderSupport({ TERM: "xterm-rex" }, "kitty"), true);
  assert.equal(placeholderSupport({ KITTY_WINDOW_ID: "1" }, "kitty"), true);
  assert.equal(placeholderSupport({ TERM_PROGRAM: "Ghostty", TMUX: "/tmp/tmux" }, "kitty"), false);
  assert.equal(placeholderSupport({ TERM_PROGRAM: "rex", TMUX: "/tmp/tmux" }, "kitty"), false);
  assert.equal(placeholderSupport({ TERM_PROGRAM: "Ghostty", TERM: "tmux-256color" }, "kitty"), false);
  assert.equal(placeholderSupport({ TERM_PROGRAM: "Ghostty" }, "iterm2"), false);
  assert.equal(placeholderSupport({ TERM_PROGRAM: "rex" }, "iterm2"), false);
  assert.equal(placeholderSupport({ TERM_PROGRAM: "Apple_Terminal" }, null), false);
  assert.equal(placeholderSupport({ TERM_PROGRAM: "WezTerm" }, "kitty"), false);
});
