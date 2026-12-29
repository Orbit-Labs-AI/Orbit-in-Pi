import { lstat, readFile } from "node:fs/promises";
import { extname } from "node:path";
import { color } from "./color-limit.mjs";
import { decode } from "./page/view.mjs";

const [, , task, file] = process.argv;
const MAX_ROWS = 10_000;
const MAX_COLS = 256;
const MAX_TABLES = 32;
const MAX_BYTES = 4 * 1024 ** 2;
let cells = 150_000;
let remaining = MAX_BYTES;

function display(value) {
  if (value === null || value === undefined) return "NULL";
  if (value instanceof Uint8Array) return `[${value.length} ${value.length === 1 ? "byte" : "bytes"}]`;
  if (value instanceof Date) return value.toISOString();
  return typeof value === "object"
    ? JSON.stringify(value, (_, v) => (typeof v === "bigint" ? String(v) : v))
    : String(value);
}

function sample(columns, records, { name, notes = [], more = false } = {}) {
  if (!columns.length) throw new Error("No readable columns.");
  const rows = [];
  for (const record of records) {
    if (rows.length === MAX_ROWS || cells < record.length || !remaining) {
      more = true;
      break;
    }
    const row = record.map(display);
    const bytes = Buffer.byteLength(JSON.stringify(row));
    if (bytes > remaining) {
      if (!rows.length) {
        const perCell = Math.floor(remaining / Math.max(row.length, 1) / 6);
        rows.push(row.map((v) => v.slice(0, perCell)));
        notes.push("Cell text shortened");
      }
      remaining = 0;
      more = true;
      break;
    }
    remaining -= bytes;
    cells -= row.length;
    rows.push(row);
  }
  if (more) notes.unshift(`Preview: first ${rows.length.toLocaleString("en")} rows`);
  return { name, columns, rows, note: notes.join(" · ") };
}

const quote = (id) => '"' + id.replaceAll('"', '""') + '"';

async function database() {
  const { snapshot } = await import("./sqlite.mjs");
  const wal = await lstat(file + "-wal").catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  const warning = wal?.isFile() && wal.size > 0 ? "Saved snapshot only: changes in the WAL are not shown." : "";
  const db = snapshot(file);
  try {
    const tables = db
      .prepare("PRAGMA main.table_list")
      .all()
      .filter(({ type, name }) => type === "table" && !name.startsWith("sqlite_"))
      .sort((a, b) => a.name.localeCompare(b.name));
    if (!tables.length) throw new Error(["No ordinary tables in the saved file.", warning].join(" ").trim());
    const result = [];
    for (const { name } of tables.slice(0, MAX_TABLES)) {
      if (!remaining || !cells) break;
      const fields = db
        .prepare(`PRAGMA main.table_xinfo(${quote(name)})`)
        .all()
        .filter(({ hidden }) => !hidden)
        .map(({ name }) => name);
      const columns = fields.slice(0, Math.min(MAX_COLS, cells));
      const notes = warning ? [warning] : [];
      if (columns.length < fields.length) notes.push(`First ${columns.length} of ${fields.length} columns`);
      const expressions = columns.map((key) => {
        const col = quote(key);
        return `CASE WHEN typeof(${col})='blob' THEN '['||length(${col})||CASE length(${col}) WHEN 1 THEN ' byte]' ELSE ' bytes]' END ELSE ${col} END AS ${col}`;
      });
      const query = db.prepare(
        `SELECT ${expressions.join(",")} FROM main.${quote(name)} NOT INDEXED LIMIT ${MAX_ROWS + 1}`,
      );
      query.setReadBigInts(true);
      function* records() {
        for (const row of query.iterate()) yield columns.map((key) => row[key]);
      }
      result.push(sample(columns, records(), { name, notes }));
    }
    if (result.length < tables.length)
      for (const table of result)
        table.note = [table.note, `Showing ${result.length} of ${tables.length} tables`].filter(Boolean).join(" · ");
    return result;
  } finally {
    db.close();
  }
}

async function parquet() {
  const { readTable } = await import("./parquet.mjs");
  const { columns, rows, notes, more } = await readTable(file, MAX_ROWS, MAX_COLS, cells);
  return [sample(columns, rows, { notes, more })];
}

async function configuration() {
  const source = await readFile(file, "utf8");
  if (task === "toml") {
    const { parse } = await import("smol-toml");
    return parse(source, { maxDepth: 64, integersAsBigInt: "asNeeded" });
  }
  const { parseAllDocuments } = (await import("yaml")).default;
  const documents = parseAllDocuments(source, {
    schema: "core",
    intAsBigInt: true,
    resolveKnownTags: false,
    logLevel: "silent",
  }).map((doc) => {
    if (doc.errors.length) throw doc.errors[0];
    return doc.toJS({ maxAliasCount: 100 });
  });
  return documents.length === 1 ? documents[0] : documents;
}

async function code() {
  const text = decode(await readFile(file));
  const language = extname(file).slice(1).toLowerCase();
  const { default: hljs } = await import("highlight.js");
  return { text, highlighted: color(hljs, text, language) };
}

try {
  const value = await { parquet, sqlite: database, yaml: configuration, toml: configuration, code }[task]();
  let nodes = 0;
  const serialized = JSON.stringify({ value }, (_, v) => {
    if (++nodes > 250_000) throw new Error("The document has too many entries.");
    return typeof v === "bigint" ? (Number.isSafeInteger(Number(v)) ? Number(v) : String(v)) : v;
  });
  if (Buffer.byteLength(serialized) > 10 * 1024 ** 2) throw new Error("The expanded preview exceeds 10 MB.");
  process.stdout.write(serialized);
} catch (error) {
  process.stdout.write(JSON.stringify({ error: String(error.message ?? error).slice(0, 500) }));
}
