import { crc32, deflateSync, inflateSync } from "node:zlib";

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
/** Eight bits for each of red, green, blue and alpha, or for the number of a color in a list. */
const FULL = [8, 6];
const LISTED = [8, 3];
/** So many colors a list can hold, and so many of them are the most common ones, unchanged. */
const COLORS = 256;
const EXACT = 160;

function chunk(type, data) {
  const out = Buffer.alloc(data.length + 12);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "latin1");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, data.length + 8)), data.length + 8);
  return out;
}

function* chunks(png) {
  for (let at = SIGNATURE.length; at < png.length; at += png.readUInt32BE(at) + 12)
    yield { type: png.toString("latin1", at + 4, at + 8), data: png.subarray(at + 8, at + 8 + png.readUInt32BE(at)) };
}

/** Lines of `line` bytes without a filter; `colors` is the list their numbers refer to. */
function encode(bytes, { width, height, line, colors }) {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set(colors ? LISTED : FULL, 8);
  const rows = Array.from({ length: height }, (_, y) => [Buffer.alloc(1), bytes.subarray(y * line, (y + 1) * line)]);
  const rgba = colors?.map((color) => [color >>> 24, (color >>> 16) & 255, (color >>> 8) & 255, color & 255]) ?? [];
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", head),
    ...(colors
      ? [
          chunk("PLTE", Buffer.from(rgba.flatMap((color) => color.slice(0, 3)))),
          chunk("tRNS", Buffer.from(rgba.map((color) => color[3]))),
        ]
      : []),
    chunk("IDAT", deflateSync(Buffer.concat(rows.flat()), { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Raw pixels of four bytes each as a PNG, which a page can show. */
export const pngOf = (pixels, width, height) => encode(pixels, { width, height, line: width * 4 });

/** The size of a PNG in pixels. */
export const sizeOf = (png) => ({ width: png.readUInt32BE(16), height: png.readUInt32BE(20) });

function paeth(left, above, corner) {
  const guess = left + above - corner;
  const [a, b, c] = [Math.abs(guess - left), Math.abs(guess - above), Math.abs(guess - corner)];
  return a <= b && a <= c ? left : b <= c ? above : corner;
}

/** The bare pixels of a PNG as Chrome writes it: four bytes each, every line with the filter that suits it. */
function pixelsOf(png) {
  const { width, height } = sizeOf(png);
  if (png[24] !== FULL[0] || png[25] !== FULL[1]) throw new Error("Only a PNG with 8-bit RGBA can lose colors.");
  const line = width * 4;
  const packed = [...chunks(png)].filter(({ type }) => type === "IDAT").map(({ data }) => data);
  const filtered = inflateSync(Buffer.concat(packed));
  const pixels = Buffer.alloc(line * height);
  for (let y = 0; y < height; y++) {
    const from = y * (line + 1) + 1;
    const filter = filtered[from - 1];
    for (let x = 0, at = y * line; x < line; x++, at++) {
      const left = x < 4 ? 0 : pixels[at - 4];
      const above = y ? pixels[at - line] : 0;
      const corner = x < 4 || !y ? 0 : pixels[at - line - 4];
      const guess = [0, left, above, (left + above) >> 1, filter === 4 ? paeth(left, above, corner) : 0][filter];
      pixels[at] = filtered[from + x] + guess;
    }
  }
  return pixels;
}

const distance = (one, other) =>
  Math.max(
    Math.abs((one >>> 24) - (other >>> 24)),
    Math.abs(((one >>> 16) & 255) - ((other >>> 16) & 255)),
    Math.abs(((one >>> 8) & 255) - ((other >>> 8) & 255)),
    Math.abs((one & 255) - (other & 255)),
  );

/** The common colors, and as many others as it takes to have one close to every color that is left. */
function listOf(colors) {
  if (colors.length <= COLORS) return colors;
  for (let far = 1; ; far++) {
    const list = colors.slice(0, EXACT);
    for (const color of colors.slice(EXACT)) {
      if (list.every((known) => distance(known, color) > far)) list.push(color);
      if (list.length > COLORS) break;
    }
    if (list.length <= COLORS) return list;
  }
}

/** The same picture with a list of 256 colors: two fifths of the size, and only the edges of letters differ by a shade. */
export function withFewColors(png) {
  const pixels = pixelsOf(png);
  const counts = new Map();
  for (let at = 0; at < pixels.length; at += 4) {
    const color = pixels.readUInt32BE(at);
    counts.set(color, (counts.get(color) ?? 0) + 1);
  }
  const colors = [...counts].sort((one, other) => other[1] - one[1]).map(([color]) => color);
  const list = listOf(colors);
  const nearest = (color) =>
    list.reduce((best, known, index) => (distance(known, color) < distance(list[best], color) ? index : best), 0);
  const numbers = new Map(colors.map((color) => [color, nearest(color)]));
  const { width, height } = sizeOf(png);
  const bytes = Buffer.alloc(width * height);
  for (let index = 0; index < bytes.length; index++) bytes[index] = numbers.get(pixels.readUInt32BE(index * 4));
  return encode(bytes, { width, height, line: width, colors: list });
}
