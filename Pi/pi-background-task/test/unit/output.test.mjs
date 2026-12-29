import assert from "node:assert/strict";
import { truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { readLogChunk } from "../../src/output/log.ts";
import { plainOutput } from "../../src/output/plain.ts";
import { endMark, MAX_LOG_BYTES } from "../../src/protocol.mjs";

test("log reads are byte bounded and continue from nextOffset", async (t) => {
  const path = join(tempDir(t), "output.log");
  await writeFile(path, "first\nsecond\nthird\n");
  const first = await readLogChunk("task", path, { limit: 6 });
  assert.deepEqual([first.text, first.nextOffset, first.endOfLog, first.truncated], ["first\n", 6, false, true]);
  const second = await readLogChunk("task", path, { offset: first.nextOffset, limit: 64 });
  assert.deepEqual([second.text, second.endOfLog], ["second\nthird\n", true]);
});

test("a full log says so as long as the command runs, instead of seeming to stand still", async (t) => {
  const path = join(tempDir(t), "output.log");
  await writeFile(path, "");
  await truncate(path, MAX_LOG_BYTES);
  const end = async () => (await readLogChunk("task", path, { offset: -16 })).text;
  assert.match(await end(), /output\.log is full; the last 64 KiB of the output follow when the task ends/);
  await writeFile(endMark(path), "");
  assert.equal(await end(), "");
});

test("a chunk never splits a UTF-8 code point", async (t) => {
  const path = join(tempDir(t), "output.log");
  await writeFile(path, "ab中文cd");
  const first = await readLogChunk("task", path, { limit: 4 });
  assert.deepEqual([first.text, first.nextOffset], ["ab", 2]);
  assert.equal((await readLogChunk("task", path, { offset: first.nextOffset, limit: 6 })).text, "中文");
});

test("output reads as the terminal shows it: no control sequences, only the last state of a redrawn line", () => {
  for (const [raw, shown] of [
    ["\x1b[31mred\x1b[0m\r\nnext\rline", "red\nline"],
    ["\x1b]0;npm run dev\x07ready\r\n", "ready\n"],
    ["\x1b]8;;https://example.com/a\x1b\\docs\x1b]8;;\x1b\\ done", "docs done"],
    ["\x1bP+q544e\x1b\\x\x1b_Gi=1;AAAA\x1b\\y\x1b(Bz", "xyz"],
    ["\x1b[?2026h\x1b[4:3m\x1b[58:2::255:0:0mframe\x1b[?2026l", "frame"],
    ["\r 10%\r 55%\r100%\r\r\ndone\r\n", "100%\ndone\n"],
    ["|\b/\b-\bok\r\n", "ok\n"],
    ["half \x1b]0;a title still being wri", "half "],
    ["half \x1b[3", "half "],
    ["bell\x07 nul\x00 tab\tkept", "bell nul tab\tkept"],
  ])
    assert.equal(plainOutput(raw), shown, JSON.stringify(raw));
});

test("a long line without line feeds is read in linear time", () => {
  const started = performance.now();
  assert.equal(plainOutput("x".repeat(64 * 1024) + "\r").length, 64 * 1024);
  assert.equal(plainOutput("ready" + "\r".repeat(64 * 1024)), "ready");
  assert.equal(plainOutput("\x1b]0;".repeat(16 * 1024)).includes("\x1b"), false);
  assert.ok(performance.now() - started < 200);
});

test("a page that would end inside a control sequence ends before it, and every page still advances", async (t) => {
  const path = join(tempDir(t), "output.log");
  const raw = "ab\x1b[31mred\x1b[0m\x1b]0;a title\x07end";
  await writeFile(path, raw);
  for (let limit = 4; limit <= 12; limit += 1) {
    let text = "";
    let pages = 0;
    for (let offset = 0, end = false; !end; pages += 1) {
      const page = await readLogChunk("task", path, { offset, limit });
      assert.ok(page.nextOffset > offset, "limit " + limit);
      text += page.text;
      offset = page.nextOffset;
      end = page.endOfLog;
      assert.ok(pages < 40);
    }
    if (limit >= 11) assert.equal(text, "abredend");
  }
  assert.equal(
    (await readLogChunk("task", path, { limit: 5, plain: false })).text,
    "ab",
    "raw pages hold whole sequences too",
  );
});

test("a negative offset reads from the end, on a whole character", async (t) => {
  const path = join(tempDir(t), "output.log");
  await writeFile(path, "first\nsecond 中文\n");
  const tail = await readLogChunk("task", path, { offset: -14 });
  assert.deepEqual([tail.text, tail.offset, tail.endOfLog], ["second 中文\n", 6, true]);
  assert.equal((await readLogChunk("task", path, { offset: -5 })).text, "文\n");
  assert.equal((await readLogChunk("task", path, { offset: -1_000 })).offset, 0);
  const part = await readLogChunk("task", path, { offset: -14, limit: 6 });
  assert.deepEqual([part.text, part.nextOffset, part.endOfLog], ["second", 12, false]);
});

test("read limits are enforced", async (t) => {
  const path = join(tempDir(t), "output.log");
  await writeFile(path, "x");
  await assert.rejects(() => readLogChunk("task", path, { limit: 65_537 }), /limitBytes/);
  await assert.rejects(() => readLogChunk("task", path, { offset: 0.5, limit: 16 }), /offset/);
});

test("a negative offset reads only the requested tail and missing logs report an error", async (t) => {
  const dir = tempDir(t);
  const path = join(dir, "output.log");
  await writeFile(path, `${"x".repeat(5_000)}\nlast line\n`);
  const { text: tail } = await readLogChunk("task", path, { offset: -100, limit: 100 });
  assert.match(tail, /x\nlast line\n$/);
  assert.equal(tail.length, 100);
  await assert.rejects(readLogChunk("task", join(dir, "missing.log")), /ENOENT/);
});

test("pagination advances over invalid UTF-8 and consumes an incomplete final character", async (t) => {
  const path = join(tempDir(t), "output.log");
  for (const raw of [[0xff], [0xe4, 0xb8], [128, 128, 128, 128, 65, 66], [65, 66, 0xf0, 0x9f, 0x98, 0x80]]) {
    const bytes = Buffer.from(raw);
    await writeFile(path, bytes);
    let text = "",
      offset = 0;
    while (offset < bytes.length) {
      const page = await readLogChunk("task", path, { offset, limit: 4 });
      assert.ok(page.nextOffset > offset);
      text += page.text;
      offset = page.nextOffset;
      assert.equal(page.endOfLog, offset === bytes.length);
    }
    assert.equal(text, bytes.toString());
  }
});
