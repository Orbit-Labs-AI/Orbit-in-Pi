import { Table } from "./table-view.mjs";
import { bytes } from "./view.mjs";
import { directory, entries } from "./zip-reader.mjs";

const MAX_ENTRIES = 20_000;
const MAX_DIRECTORY = 4 * 1024 ** 2;
const MAX_STREAM = 128 * 1024 ** 2;

async function zip({ source, size }) {
  if (size < 22) throw new Error("Empty or invalid archive.");
  const first = Math.max(0, size - 65557);
  const tail = await bytes(source, first, size);
  const index = directory(tail);
  if (!index || index.offset + index.size > size || index.offset === 0xffffffff)
    throw new Error("Invalid ZIP directory or ZIP64 archive.");
  const end = index.offset + Math.min(MAX_DIRECTORY, index.size);
  const data = index.offset >= first ? tail.subarray(index.offset - first) : await bytes(source, index.offset, end);
  const rows = [];
  try {
    for (const file of entries(data, Math.min(MAX_ENTRIES, index.count))) rows.push([file.name, String(file.expanded)]);
  } catch (error) {
    if (index.size <= MAX_DIRECTORY || !rows.length) throw error;
    return { rows, note: `Showing ${rows.length} of ${index.count} entries: directory exceeds 4 MB.` };
  }
  return { rows, note: rows.length < index.count ? `Showing ${rows.length} of ${index.count} entries` : "" };
}

function stream({ source, size, format }) {
  let start = 0;
  const raw = new ReadableStream({
    async pull(controller) {
      if (start === size) {
        controller.close();
        return;
      }
      const end = Math.min(start + 1024 ** 2, size);
      controller.enqueue(await bytes(source, start, end));
      start = end;
    },
  });
  return format === "tar" ? raw : raw.pipeThrough(new DecompressionStream("gzip"));
}

const decoder = new TextDecoder();

function attributes(data) {
  const result = {};
  for (const line of decoder.decode(data).split("\n")) {
    const match = /^\d+ (path|size)=(.*)$/.exec(line);
    if (match) result[match[1]] = match[2];
  }
  return result;
}

function header(block) {
  const string = (start, end) => decoder.decode(block.subarray(start, end)).split("\0", 1)[0];
  const size = Number.parseInt(string(124, 136), 8);
  const checksum = block.reduce((sum, b, i) => sum + (i >= 148 && i < 156 ? 32 : b), 0);
  if (checksum !== Number.parseInt(string(148, 156), 8) || !Number.isSafeInteger(size) || size < 0)
    throw new Error("Invalid TAR header or entry size.");
  const prefix = string(257, 263) === "ustar" ? string(345, 500) : "";
  return { type: string(156, 157), name: [prefix, string(0, 100)].filter(Boolean).join("/"), size };
}

/** Keep a single header or a bounded metadata record. File contents are skipped, including inside gzip. */
async function tar(input) {
  const rows = [];
  const block = new Uint8Array(512);
  let offset = 0,
    skip = 0,
    total = 0,
    meta,
    global = {},
    next = {};
  for await (const chunk of input) {
    total += chunk.length;
    if (total > MAX_STREAM) return { rows, note: "Listing stopped after 128 MB of expanded data." };
    for (let at = 0; at < chunk.length;) {
      if (skip) {
        const n = Math.min(skip, chunk.length - at);
        if (meta && meta.at < meta.data.length) {
          const copy = Math.min(n, meta.data.length - meta.at);
          meta.data.set(chunk.subarray(at, at + copy), meta.at);
          meta.at += copy;
        }
        at += n;
        skip -= n;
        if (!skip && meta) {
          if (meta.type === "L") next.path = decoder.decode(meta.data).split("\0", 1)[0];
          else if (meta.type === "x") Object.assign(next, attributes(meta.data));
          else if (meta.type === "g") Object.assign(global, attributes(meta.data));
          meta = undefined;
        }
        continue;
      }
      const n = Math.min(512 - offset, chunk.length - at);
      block.set(chunk.subarray(at, at + n), offset);
      at += n;
      offset += n;
      if (offset < 512) continue;
      offset = 0;
      if (!block.some(Boolean)) return { rows };
      const entry = header(block);
      let size = entry.size;
      if (["x", "g", "L", "K"].includes(entry.type)) {
        if (size > 64 * 1024) throw new Error("TAR metadata exceeds 64 KB.");
        meta = size ? { type: entry.type, at: 0, data: new Uint8Array(size) } : undefined;
      } else {
        size = Number(next.size ?? global.size ?? size);
        if (!Number.isSafeInteger(size) || size < 0) throw new Error("Invalid TAR size.");
        if (rows.length === MAX_ENTRIES) return { rows, note: "Showing the first 20,000 entries." };
        rows.push([next.path ?? global.path ?? entry.name, String(size)]);
        next = {};
      }
      skip = 512 * Math.ceil(size / 512);
    }
  }
  if (offset || skip) throw new Error("Truncated TAR data.");
  return { rows };
}

async function contents(options) {
  if (options.format === "zip") return zip(options);
  if (!["tar", "tgz", "gz"].includes(options.format)) throw new Error("Unknown archive syntax.");
  const input = stream(options);
  if (options.format !== "gz" || /\.tar\.gz$/i.test(options.name)) return tar(input);
  let size = 0;
  for await (const chunk of input) {
    size += chunk.length;
    if (size > MAX_STREAM) throw new Error("The expanded file exceeds 128 MB.");
  }
  return { rows: [[options.name.slice(0, -3), String(size)]] };
}

export async function openView(stage, options) {
  const listing = await contents(options);
  if (!listing.rows.length) throw new Error(listing.note ?? "Empty or invalid archive.");
  return new Table(stage, options, [{ columns: ["Name", "Bytes"], ...listing }]);
}
