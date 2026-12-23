import { crc32, deflateSync, inflateSync } from "node:zlib";

const SIGNATURE_BYTES = 8;
/** Channels per pixel by PNG color type: gray, RGB, palette, gray with alpha, RGBA. */
const CHANNELS: Readonly<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

function chunk(type: string, data: Buffer): Buffer {
  const result = Buffer.alloc(data.length + 12);
  result.writeUInt32BE(data.length, 0);
  result.write(type, 4, "latin1");
  data.copy(result, 8);
  result.writeUInt32BE(crc32(result.subarray(4, data.length + 8)), data.length + 8);
  return result;
}

/** Whether a coded row has the pixels of the one above it: only the filters 0 and 1 say so in full instead of with zeros. */
function repeats(row: Buffer, above: Buffer, zeros: Buffer): boolean {
  const filter = row[0] ?? 0;
  return filter < 2 ? row.equals(above) : filter !== 3 && row.compare(zeros, 1, zeros.length, 1) === 0;
}

/**
 * The top of a PNG: `rows` rows, and all that follow until the rest only repeats the last one. A row is only ever coded
 * relative to the ones above it, so this takes no decoding of pixels. Anything but a plain, taller PNG is returned as it is.
 */
export function topOfPng(base64: string, rows: number): string {
  const png = Buffer.from(base64, "base64");
  const header = Buffer.from(png.subarray(16, 29));
  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  const depth = header.readUInt8(8);
  const channels = CHANNELS[header.readUInt8(9)];
  if (!channels || header[12] !== 0 || rows < 1 || rows >= height) return base64;
  const head: Buffer[] = [],
    data: Buffer[] = [];
  for (let offset = SIGNATURE_BYTES; offset + 12 <= png.length;) {
    const end = offset + 12 + png.readUInt32BE(offset);
    const type = png.toString("latin1", offset + 4, offset + 8);
    if (type === "IDAT") data.push(png.subarray(offset + 8, end - 4));
    else if (type !== "IHDR" && type !== "IEND" && !data.length) head.push(png.subarray(offset, end));
    offset = end;
  }
  const rowBytes = 1 + Math.ceil((width * channels * depth) / 8);
  const coded = inflateSync(Buffer.concat(data)),
    zeros = Buffer.alloc(rowBytes);
  const row = (index: number): Buffer => coded.subarray(rowBytes * index, rowBytes * (index + 1));
  let end = height;
  while (end > rows && repeats(row(end - 1), row(end - 2), zeros)) end--;
  if (end === height) return base64;
  header.writeUInt32BE(end, 4);
  const pixels = coded.subarray(0, rowBytes * end);
  return Buffer.concat([
    png.subarray(0, SIGNATURE_BYTES),
    chunk("IHDR", header),
    ...head,
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]).toString("base64");
}
