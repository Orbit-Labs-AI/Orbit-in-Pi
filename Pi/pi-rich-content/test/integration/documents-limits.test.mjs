import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join, dirname } from "node:path";
import sqlite, { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { deflateRawSync } from "node:zlib";
import { PageServer } from "../../src/browser/page-server.ts";
import { pageDocument } from "../../src/documents/document.ts";
import { inflate, ZipReader } from "../../src/documents/page/zip-reader.mjs";
import { snapshot } from "../../src/documents/sqlite.mjs";
import { documents } from "../support/documents.mjs";
import { database, parquet, largeZip, extendedTar } from "../support/formats.mjs";
import { noisePng } from "../support/visual-fixtures.mjs";
import { zip } from "../support/zip.mjs";

function intercept(t, run) {
  const original = childProcess.execFile;
  childProcess.execFile = run;
  syncBuiltinESMExports();
  t.after(() => {
    childProcess.execFile = original;
    syncBuiltinESMExports();
  });
  return original;
}

test("a failed parser is contained in a separate process with hard time, heap and output limits", async (t) => {
  const f = documents(t);
  let observed;
  const original = intercept(t, (binary, args, options, done) => {
    const child = original(binary, ["-e", "process.exit(9)"], options, done);
    observed = { binary, args, options, pid: child.pid };
    return child;
  });
  await assert.rejects(pageDocument(f.write("broken.parquet", parquet())), /isolated parser stopped/);
  const { binary, args, options, pid } = observed;
  assert.ok(pid > 0 && pid !== process.pid);
  assert.equal(binary, process.execPath);
  assert.ok(args.includes("--max-old-space-size=96"));
  assert.match(args[1], /parse-worker\.mjs$/);
  assert.equal(options.timeout, 6000);
  assert.equal(options.killSignal, "SIGKILL");
  assert.ok(options.maxBuffer > 0 && options.maxBuffer <= 12 * 1024 ** 2);
  assert.match((await pageDocument(f.write("other.txt", "still here"))).html, /other\.txt/);
});

test(
  "image conversion removes its temporary output even when the system converter fails",
  { skip: process.platform !== "darwin" },
  async (t) => {
    const f = documents(t);
    let directory;
    const exec = intercept(t, (binary, args, options, done) => {
      assert.equal(options.killSignal, "SIGKILL");
      if (args.includes("--out")) {
        directory = dirname(args.at(-1));
        assert.ok(existsSync(directory));
        done(new Error("test conversion interrupted"));
      } else exec(binary, args, options, (error, stdout, stderr) => done(error, { stdout, stderr }));
    });
    await assert.rejects(pageDocument(f.write("input.tiff", noisePng(32, 32))), /conversion interrupted/);
    assert.equal(existsSync(directory), false);
  },
);

test("SQLite snapshots remain read-only and untrusted, skip generated values, and sample a large blob by length", async (t) => {
  const f = documents(t);
  const dir = join(f.directory, "data");
  const file = database(
    f.write("data/notes.sqlite", ""),
    "CREATE TABLE files(name TEXT,body BLOB,calculated AS (name||'x')); INSERT INTO files(name,body) VALUES ('Photo',zeroblob(5242880))",
  );
  const before = readFileSync(file);
  const constructor = t.mock.method(sqlite, "DatabaseSync");
  const db = snapshot(file);
  try {
    const opening = constructor.mock.calls[0].arguments;
    assert.match(opening[0], /\?immutable=1$/);
    assert.equal(opening[1].readOnly, true);
    assert.equal(opening[1].allowExtension, false);
    assert.equal(db.prepare("PRAGMA trusted_schema").get().trusted_schema, 0);
    assert.equal(db.prepare("PRAGMA query_only").get().query_only, 1);
    db.exec("PRAGMA query_only=OFF");
    assert.throws(() => db.exec("DELETE FROM files"), /readonly/i);
  } finally {
    db.close();
  }
  const page = await f.open("data/notes.sqlite");
  assert.deepEqual(page.problems, [], await f.text(page));
  assert.match(await f.text(page), /Photo\s+\[5242880 bytes\]/);
  assert.doesNotMatch(await f.text(page), /calculated/);
  assert.deepEqual(readFileSync(file), before);
  assert.deepEqual(readdirSync(dir), ["notes.sqlite"]);
});

test("database previews retain rows and identify every cut and uncommitted WAL snapshot", async (t) => {
  const f = documents(t);
  const make = (name, sql) => database(join(f.directory, name + ".sqlite"), sql);
  const many = "WITH RECURSIVE r(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM r WHERE n<12000) SELECT ";
  make(
    "large",
    "CREATE TABLE records AS " + many + Array.from({ length: 16 }, (_, i) => "n AS c" + i).join(",") + " FROM r",
  );
  make("notes", "CREATE TABLE records AS " + many + "n, printf('%0500d',n) AS message FROM r");
  make("small", Array.from({ length: 40 }, (_, i) => "CREATE TABLE t" + i + "(item);").join(""));
  const live = new DatabaseSync(join(f.directory, "live.sqlite"));
  t.after(() => live.close());
  live.exec(
    "PRAGMA journal_mode=WAL; CREATE TABLE entries(item); INSERT INTO entries VALUES ('saved'); PRAGMA wal_checkpoint(TRUNCATE); INSERT INTO entries VALUES ('later')",
  );
  for (const [name, data, expected] of [
    ["large.sqlite", undefined, /first 9,375 rows[\s\S]*c15[\s\S]*1/],
    ["notes.sqlite", undefined, /first [1-9],\d{3} rows[\s\S]*message/],
    ["small.sqlite", undefined, /32 of 40 tables/],
    ["live.sqlite", undefined, /WAL[\s\S]*saved/],
    ["records.parquet", parquet({ count: 12000, width: 16 }), /first 9,375 rows[\s\S]*OrbitText/],
    ["one.parquet", parquet({ count: 11000 }), /first 10,000 rows/],
    ["date.parquet", parquet({ dates: true }), /name\s+1970-01-01T/],
  ]) {
    const page = await f.open(name, data);
    const text = await f.text(page);
    assert.deepEqual(page.problems, [], name + ": " + text.slice(0, 150));
    assert.match(text, expected, name);
    if (name !== "date.parquet")
      assert.ok(await f.element(".reader-alert", "e.checkVisibility() && e.textContent.length>0"), name);
  }
});

test("Parquet page counts must fit their column before decoding", async (t) => {
  const f = documents(t);
  await assert.rejects(
    pageDocument(f.write("mismatch.parquet", parquet({ count: 1, pageCount: 2 }))),
    /Invalid or oversized Parquet page/,
  );
});

test("large archive listings read central directories or stream past bodies and honor extended names", async (t) => {
  const f = documents(t);
  largeZip(join(f.directory, "reports.zip"));
  const ranges = [];
  const answer = PageServer.prototype.answer;
  t.mock.method(PageServer.prototype, "answer", async function (...args) {
    const response = await answer.apply(this, args);
    if (args[0].request.url.endsWith("/.pi/source/reports.zip"))
      ranges.push([response.responseCode, Buffer.byteLength(response.body, "base64")]);
    return response;
  });
  assert.match(await f.text(await f.open("reports.zip")), /报告\.txt/);
  assert.deepEqual(ranges, [[206, 65557]]);
  const listing = await f.text(await f.open("extended.tgz", extendedTar()));
  assert.match(listing, /directory\/name\.txt\s+34603008/);
  assert.match(listing, /gnu\/directory/);
  assert.doesNotMatch(listing, /PaxHeader|LongLink|abbreviated/);
});

test("expanded data limits hold independently of a compressed entry's claimed size", async () => {
  const data = deflateRawSync(Buffer.alloc(200_000));
  await assert.rejects(inflate(data, "deflate-raw", 1024), /too large/);
  const book = zip({ chapter: "abc" });
  const directory = book.readUInt32LE(book.length - 6);
  book.writeUInt32LE(16 * 1024 ** 2 + 1, directory + 24);
  await assert.rejects(new ZipReader(book).read("chapter"), /too large/);
});
