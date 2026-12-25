import { open } from "node:fs/promises";
import { gunzipSync, zstdDecompressSync } from "node:zlib";
import { parquetMetadataAsync, parquetRead, parquetSchema, snappyUncompress } from "hyparquet";
import { parquetHeader } from "hyparquet/src/column.js";

const MAX_BYTES = 64 * 1024 ** 2;
const MAX_VALUES = 2_000_000;

function bounded(n, max = MAX_BYTES) {
  if (!Number.isSafeInteger(n) || n < 0 || n > max)
    throw new Error("Invalid or oversized Parquet page, count or offset.");
  return n;
}

/** Column metadata and individual page headers can disagree. Check the same bytes the decoder will consume. */
function checkPages(view, count) {
  const reader = { view, offset: 0 };
  let expanded = 0;
  let values = 0;
  while (reader.offset < view.byteLength) {
    const header = parquetHeader(reader);
    expanded += bounded(header.uncompressed_page_size);
    bounded(expanded);
    reader.offset += bounded(header.compressed_page_size, view.byteLength - reader.offset);
    const info = header.data_page_header ?? header.data_page_header_v2;
    if (info) {
      values += bounded(info.num_values, MAX_VALUES);
      bounded(values, count);
      if (info.num_rows !== undefined) {
        bounded(info.num_rows, MAX_VALUES);
        bounded(info.num_nulls, info.num_values);
        bounded(info.definition_levels_byte_length + info.repetition_levels_byte_length, header.uncompressed_page_size);
      }
    }
    if (header.dictionary_page_header) bounded(header.dictionary_page_header.num_values, MAX_VALUES);
  }
  return expanded;
}

function plan(metadata, limit, names) {
  const chunks = [];
  let rows = 0,
    expanded = 0,
    packed = 0;
  for (const group of metadata.row_groups) {
    if (rows >= limit) break;
    bounded(Number(group.num_rows), MAX_VALUES);
    const entries = [];
    for (const column of group.columns) {
      const part = column.meta_data;
      if (!part || column.file_path || part.path_in_schema.length > 32)
        throw new Error("Only local, unencrypted Parquet columns up to 32 levels deep can be shown.");
      if (!names.has(part.path_in_schema[0])) continue;
      expanded += bounded(Number(part.total_uncompressed_size));
      const start = Number(part.dictionary_page_offset || part.data_page_offset);
      const length = bounded(Number(part.total_compressed_size));
      packed += length;
      entries.push({ start, end: start + length, count: bounded(Number(part.num_values), MAX_VALUES) });
    }
    if (expanded > MAX_BYTES || packed > MAX_BYTES) {
      if (!rows) throw new Error("The first Parquet row group exceeds the 64 MB decoding budget.");
      break;
    }
    chunks.push(...entries);
    rows += Number(group.num_rows);
  }
  return { chunks, rows: Math.min(limit, rows) };
}

export async function readTable(path, maxRows, maxColumns, cells) {
  const handle = await open(path, "r");
  try {
    const { size } = await handle.stat();
    if (size < 12) throw new Error("Invalid Parquet footer.");
    let chunks;
    let remaining = MAX_BYTES;
    let expansion = MAX_BYTES;
    const file = {
      byteLength: size,
      async slice(start, end = size) {
        bounded(start, size);
        bounded(end - start, size - start);
        if (!chunks && end - start > 4 * 1024 ** 2) throw new Error("Parquet footer exceeds 4 MB.");
        if (chunks) remaining -= bounded(end - start, remaining);
        const data = new Uint8Array(end - start);
        if ((await handle.read(data, 0, data.length, start)).bytesRead !== data.length)
          throw new Error("The file changed. Reload it.");
        if (chunks) {
          const inside = chunks.filter((c) => c.start >= start && c.end <= end);
          if (!inside.length) throw new Error("Unexpected Parquet column range.");
          for (const c of inside) {
            const view = new DataView(data.buffer, c.start - start, c.end - c.start);
            expansion -= bounded(checkPages(view, c.count), expansion);
          }
        }
        return data.buffer;
      },
    };
    const metadata = await parquetMetadataAsync(file, { geoparquet: false, initialFetchSize: 8 });
    if (metadata.schema.length > 4096 || metadata.row_groups.length > 4096)
      throw new Error("Too many Parquet fields or row groups.");
    const fields = parquetSchema(metadata).children.map(({ element }) => element.name);
    const columns = fields.slice(0, maxColumns);
    const notes = columns.length === fields.length ? [] : [`First ${columns.length} of ${fields.length} columns`];
    const layout = plan(metadata, Math.min(maxRows, Math.floor(cells / columns.length)), new Set(columns));
    chunks = layout.chunks;
    const compressors = {
      SNAPPY(input, n) {
        const result = new Uint8Array(bounded(n));
        snappyUncompress(input, result);
        return result;
      },
      GZIP: (input, n) => gunzipSync(input, { maxOutputLength: bounded(n) }),
      ZSTD: (input, n) => zstdDecompressSync(input, { maxOutputLength: bounded(n) }),
    };
    let rows = [];
    if (layout.rows)
      await parquetRead({
        file,
        metadata,
        columns,
        compressors,
        rowEnd: layout.rows,
        onComplete: (result) => {
          rows = result;
        },
      });
    return { columns, rows, notes, more: metadata.num_rows > rows.length };
  } finally {
    await handle.close();
  }
}
