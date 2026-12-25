import { crc32 } from "node:zlib";

export const RASTER_LIMITS = Object.freeze({ side: 8192, pixels: 4_000_000, bytes: 8 * 1024 * 1024 });

function fail() {
  throw new Error("Unsupported or unbounded image.");
}

export const PHOTO_LIMITS = Object.freeze({ side: 65535, pixels: 50_000_000, bytes: 64 * 1024 * 1024 });

export function boundedDimensions(size, limits = RASTER_LIMITS) {
  return (
    Number.isInteger(size.widthPx) &&
    Number.isInteger(size.heightPx) &&
    size.widthPx >= 1 &&
    size.heightPx >= 1 &&
    size.widthPx <= limits.side &&
    size.heightPx <= limits.side &&
    size.widthPx * size.heightPx <= limits.pixels
  );
}

function dimensions(widthPx, heightPx) {
  const size = { widthPx, heightPx };
  if (!boundedDimensions(size, PHOTO_LIMITS)) fail();
  return size;
}

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const PNG_CRITICAL = ["IHDR", "PLTE", "IDAT", "IEND"];

// Strip ancillary metadata other than transparency before entering a decoder.
const PNG_KEPT = ["IHDR", "PLTE", "tRNS", "IDAT", "IEND"];

function* pngChunks(bytes) {
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (end > bytes.length || crc32(bytes.subarray(offset + 4, end - 4)) !== bytes.readUInt32BE(end - 4)) fail();
    yield { type: bytes.toString("ascii", offset + 4, offset + 8), length, offset, end };
    offset = end;
  }
}

function pngRefused(type) {
  return type === "acTL" || (!PNG_CRITICAL.includes(type) && /^[A-Z]/.test(type));
}

function boundedPng(bytes) {
  if (bytes.length < 45 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) fail();

  let size;
  let hasData = false;
  const parts = [bytes.subarray(0, 8)];
  for (const chunk of pngChunks(bytes)) {
    if (chunk.type === "IHDR") {
      if (size || chunk.length !== 13) fail();
      size = dimensions(bytes.readUInt32BE(chunk.offset + 8), bytes.readUInt32BE(chunk.offset + 12));
    } else if (!size) fail();
    if (pngRefused(chunk.type)) fail();
    if (PNG_KEPT.includes(chunk.type)) parts.push(bytes.subarray(chunk.offset, chunk.end));
    if (chunk.type === "IDAT" && chunk.length > 0) hasData = true;
    if (chunk.type === "IEND") return pngEnd(bytes, chunk, { size, hasData, parts });
  }
  return fail();
}

function pngEnd(bytes, chunk, image) {
  if (!image.size || chunk.length !== 0 || chunk.end !== bytes.length || !image.hasData) fail();
  const intact = image.parts.reduce((size, part) => size + part.length, 0) === bytes.length;
  return { ...image.size, bytes: intact ? bytes : Buffer.concat(image.parts) };
}

// C4 (DHT), C8 (JPG) and CC (DAC) share this range but are not frames.
function isFrameMarker(marker) {
  return marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
}

// Stuffed zeros and restart markers continue entropy-coded data.
function continuesScan(marker) {
  return marker === 0 || (marker >= 0xd0 && marker <= 0xd7);
}

function jpegSegmentLength(bytes, offset, marker) {
  if (marker === 0xd8 || marker === 0xdc || offset + 2 > bytes.length) fail();
  const length = bytes.readUInt16BE(offset);
  if (length < 2 || offset + length > bytes.length) fail();
  return length;
}

function jpegFrame(bytes, segment, size) {
  if (size || ![0xc0, 0xc1, 0xc2].includes(segment.marker) || segment.length < 8) fail();
  return dimensions(bytes.readUInt16BE(segment.offset + 5), bytes.readUInt16BE(segment.offset + 3));
}

function jpegEnd(bytes, end, size, hadScan) {
  if (!size || !hadScan) fail();
  return { ...size, bytes: bytes.subarray(0, end) };
}

// Orientation is the short value in the first TIFF directory. Ignore invalid metadata rather than following offsets.
function orientation(bytes) {
  if (bytes.toString("latin1", 0, 6) === "Exif\0\0") bytes = bytes.subarray(6);
  if (bytes.length < 10) return;
  const big = bytes.toString("latin1", 0, 2) === "MM";
  if (!big && bytes.toString("latin1", 0, 2) !== "II") return;
  const word = (at) => (big ? bytes.readUInt16BE(at) : bytes.readUInt16LE(at));
  const long = (at) => (big ? bytes.readUInt32BE(at) : bytes.readUInt32LE(at));
  const directory = long(4);
  if (word(2) !== 42 || directory < 8 || directory + 2 > bytes.length) return;
  for (let i = 0, at = directory + 2; i < word(directory) && at + 12 <= bytes.length; i++, at += 12) {
    if (word(at) !== 0x112 || word(at + 2) !== 3 || long(at + 4) !== 1) continue;
    const value = word(at + 8);
    if (value >= 1 && value <= 8) return value;
  }
}

function boundedJpeg(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) fail();

  let size;
  let turn;
  let scan = false,
    hadScan = false,
    offset = 2;
  while (offset < bytes.length) {
    if (bytes[offset++] !== 0xff) {
      if (scan) continue;
      fail();
    }
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (scan && continuesScan(marker)) continue;
    if (marker === 0xd9) return { ...jpegEnd(bytes, offset, size, hadScan), turn };
    const length = jpegSegmentLength(bytes, offset, marker);
    if (marker === 0xe1 && !scan) turn ??= orientation(bytes.subarray(offset + 2, offset + length));
    if (isFrameMarker(marker)) size = jpegFrame(bytes, { offset, marker, length }, size);
    scan = marker === 0xda;
    if (scan) {
      if (!size) fail();
      hadScan = true;
    }
    offset += length;
  }
  return fail();
}

function colorTableBytes(packed) {
  return packed & 0x80 ? 3 * 2 ** ((packed & 7) + 1) : 0;
}

function skipSubBlocks(bytes, start) {
  let offset = start;
  while (offset < bytes.length) {
    const length = bytes[offset++];
    if (offset + length > bytes.length) fail();
    offset += length;
    if (length === 0) return offset;
  }
  return fail();
}

// Stop at the first frame. Its own dimensions must fit the declared canvas.
function gifFrameEnd(bytes, offset, size) {
  if (offset + 9 > bytes.length) fail();
  const frame = dimensions(bytes.readUInt16LE(offset + 4), bytes.readUInt16LE(offset + 6));
  if (
    bytes.readUInt16LE(offset) + frame.widthPx > size.widthPx ||
    bytes.readUInt16LE(offset + 2) + frame.heightPx > size.heightPx
  )
    fail();
  const data = offset + 9 + colorTableBytes(bytes[offset + 8]);
  if (data >= bytes.length || bytes[data] < 2 || bytes[data] > 8) fail();
  return skipSubBlocks(bytes, data + 1);
}

function boundedGif(bytes) {
  if (bytes.length < 14 || !/^GIF8[79]a$/.test(bytes.toString("ascii", 0, 6))) fail();
  const size = dimensions(bytes.readUInt16LE(6), bytes.readUInt16LE(8));
  let offset = 13 + colorTableBytes(bytes[10]);
  while (offset < bytes.length) {
    const marker = bytes[offset++];
    // Extensions before the first frame are kept; label byte, then sub-blocks.
    if (marker === 0x21) {
      offset = skipSubBlocks(bytes, offset + 1);
      continue;
    }
    if (marker !== 0x2c) fail();
    const end = gifFrameEnd(bytes, offset, size);
    return { ...size, bytes: Buffer.concat([bytes.subarray(0, end), Buffer.from([0x3b])]) };
  }
  return fail();
}

const WEBP_BITSTREAMS = new Map([
  [
    "VP8 ",
    (bytes, start, length) => {
      if (length < 10 || bytes[start + 3] !== 0x9d || bytes[start + 4] !== 1 || bytes[start + 5] !== 0x2a) fail();
      return dimensions(bytes.readUInt16LE(start + 6) & 0x3fff, bytes.readUInt16LE(start + 8) & 0x3fff);
    },
  ],
  [
    "VP8L",
    (bytes, start, length) => {
      if (length < 5 || bytes[start] !== 0x2f) fail();
      const bits = bytes.readUInt32LE(start + 1);
      return dimensions((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    },
  ],
]);

function isWebp(bytes) {
  return (
    bytes.length >= 30 &&
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP" &&
    bytes.readUInt32LE(4) + 8 === bytes.length
  );
}

function webpCanvas(bytes, start, length, canvas) {
  if (canvas || length !== 10 || bytes[start] & 2) fail();
  return dimensions(bytes.readUIntLE(start + 4, 3) + 1, bytes.readUIntLE(start + 7, 3) + 1);
}

function boundedWebp(bytes) {
  if (!isWebp(bytes)) fail();

  let canvas, turn;
  let image;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const type = bytes.toString("ascii", offset, offset + 4);
    const length = bytes.readUInt32LE(offset + 4),
      start = offset + 8,
      end = start + length + (length & 1);
    if (end > bytes.length || type === "ANIM" || type === "ANMF") fail();
    if (type === "EXIF") turn ??= orientation(bytes.subarray(start, start + length));
    if (type === "VP8X") canvas = webpCanvas(bytes, start, length, canvas);
    const bitstream = WEBP_BITSTREAMS.get(type);
    if (bitstream) image = image ? fail() : bitstream(bytes, start, length);
    offset = end;
  }
  if (!image || (canvas && (canvas.widthPx !== image.widthPx || canvas.heightPx !== image.heightPx))) fail();
  return { ...image, bytes, turn };
}

const RASTERS = new Map([
  ["image/png", boundedPng],
  ["image/jpeg", boundedJpeg],
  ["image/gif", boundedGif],
  ["image/webp", boundedWebp],
]);

// Check the dimensions of each bitstream, not just the outer canvas header.
export function boundedRaster(bytes, mime, limits = RASTER_LIMITS) {
  if (bytes.length > limits.bytes) fail();
  const bounded = RASTERS.get(mime);
  const raster = bounded ? bounded(bytes) : fail();
  if (!boundedDimensions(raster, limits)) fail();
  return raster;
}

// resvg premultiplies alpha. Return straight RGBA for compositing on any surface.
export function straightAlpha(pixels) {
  let visible = false;
  for (let offset = 0; offset < pixels.length; offset += 4) {
    const alpha = pixels[offset + 3];
    if (!alpha) continue;
    visible = true;
    if (alpha < 255)
      for (let channel = 0; channel < 3; channel++) {
        pixels[offset + channel] = Math.min(255, Math.round((pixels[offset + channel] * 255) / alpha));
      }
  }
  return visible;
}
