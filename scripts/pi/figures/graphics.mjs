import { crc32, deflateSync, inflateSync } from "node:zlib";

/** Kitty's marks for rows and columns of a picture, in order (its rowcolumn-diacritics.txt), as hexadecimal code points. */
const MARKS = new Map(
  (
    "305 30d 30e 310 312 33d 33e 33f 346 34a 34b 34c 350 351 352 357 35b 363 364 365 366 367 368 369 36a 36b " +
    "36c 36d 36e 36f 483 484 485 486 487 592 593 594 595 597 598 599 59c 59d 59e 59f 5a0 5a1 5a8 5a9 5ab 5ac " +
    "5af 5c4 610 611 612 613 614 615 616 617 657 658 659 65a 65b 65d 65e 6d6 6d7 6d8 6d9 6da 6db 6dc 6df 6e0 " +
    "6e1 6e2 6e4 6e7 6e8 6eb 6ec 730 732 733 735 736 73a 73d 73f 740 741 743 745 747 749 74a 7eb 7ec 7ed 7ee " +
    "7ef 7f0 7f1 7f3 816 817 818 819 81b 81c 81d 81e 81f 820 821 822 823 825 826 827 829 82a 82b 82c 82d 951 " +
    "953 954 f82 f83 f86 f87 135d 135e 135f 17dd 193a 1a17 1a75 1a76 1a77 1a78 1a79 1a7a 1a7b 1a7c 1b6b 1b6d " +
    "1b6e 1b6f 1b70 1b71 1b72 1b73 1cd0 1cd1 1cd2 1cda 1cdb 1ce0 1dc0 1dc1 1dc3 1dc4 1dc5 1dc6 1dc7 1dc8 1dc9 " +
    "1dcb 1dcc 1dd1 1dd2 1dd3 1dd4 1dd5 1dd6 1dd7 1dd8 1dd9 1dda 1ddb 1ddc 1ddd 1dde 1ddf 1de0 1de1 1de2 1de3 " +
    "1de4 1de5 1de6 1dfe 20d0 20d1 20d4 20d5 20d6 20d7 20db 20dc 20e1 20e7 20e9 20f0 2cef 2cf0 2cf1 2de0 2de1 " +
    "2de2 2de3 2de4 2de5 2de6 2de7 2de8 2de9 2dea 2deb 2dec 2ded 2dee 2def 2df0 2df1 2df2 2df3 2df4 2df5 2df6 " +
    "2df7 2df8 2df9 2dfa 2dfb 2dfc 2dfd 2dfe 2dff a66f a67c a67d a6f0 a6f1 a8e0 a8e1 a8e2 a8e3 a8e4 a8e5 a8e6 " +
    "a8e7 a8e8 a8e9 a8ea a8eb a8ec a8ed a8ee a8ef a8f0 a8f1 aab0 aab2 aab3 aab7 aab8 aabe aabf aac1 fe20 fe21 " +
    "fe22 fe23 fe24 fe25 fe26 10a0f 10a38 1d185 1d186 1d187 1d188 1d189 1d1aa 1d1ab 1d1ac 1d1ad 1d242 1d243 " +
    "1d244"
  )
    .trim()
    .split(" ")
    .map((code, index) => [String.fromCodePoint(Number.parseInt(code, 16)), index]),
);
/** Private characters that stand for the cells of pictures: an emulator splits some of the marks off. */
const CELLS = 0xf0000;
const COLUMNS = 300;
const PLACEHOLDERS = /\x1b\[38;2;(\d+);(\d+);(\d+)m((?:\u{10eeee}\p{M}*)+)/gu;
/** Addresses of links would show underlined, which terminals do only under the pointer. */
const LINKS = /\x1b\]8;[^\x07\x1b]*(?:\x07|\x1b\\)/g;
const COMMAND = /\x1b_G([^;\x1b]*)(?:;([^\x1b]*))?\x1b\\/g;

function pngChunk(type, data) {
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, "latin1");
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, data.length + 8)), data.length + 8);
  return chunk;
}

/** Raw pixels of four bytes each as a PNG, which a page can show. */
function pngOf(pixels, width, height) {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  // Eight bits for each of red, green, blue and alpha.
  head.set([8, 6], 8);
  const line = width * 4;
  const rows = Array.from({ length: height }, (_, y) => [Buffer.alloc(1), pixels.subarray(y * line, (y + 1) * line)]);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", head),
    pngChunk("IDAT", deflateSync(Buffer.concat(rows.flat()))),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/** What a command carries: a PNG (100), or the bare pixels (32) of a picture, which may be compressed. */
function pictureOf({ f: format = "32", o: packed, s: width, v: height }, data) {
  const bytes = Buffer.from(data, "base64");
  if (format === "100") return bytes;
  if (format !== "32") throw new Error(`The picture has the format ${format}, which this tool cannot read.`);
  return pngOf(packed === "z" ? inflateSync(bytes) : bytes, Number(width), Number(height));
}

/** The size of a PNG in pixels. */
const sizeOf = (png) => ({ width: png.readUInt32BE(16), height: png.readUInt32BE(20) });

/**
 * The pictures a program gave a terminal with Kitty's graphics protocol. `write` puts the text between the commands into
 * a terminal, and `cursor` says where it is then: that is where a picture without placeholder cells stands.
 */
export async function readGraphics(output, { write, cursor }) {
  const pictures = new Map();
  const ids = new Map();
  /** How many cells each picture with placeholders covers. */
  const grids = new Map();
  let placed = [];
  let open;
  let at = 0;
  const finish = ({ controls, data }) => {
    const { a: action = "t", c, h, i: id, r, U, w, x = 0, y = 0 } = controls;
    // A question whether the terminal could read a file.
    if (action === "q") return;
    if (data) pictures.set(id, pictureOf(controls, data));
    const grid = { columns: Number(c), rows: Number(r) };
    if (U) grids.set(id, grid);
    else if (action === "T" || action === "p") {
      const size = pictures.has(id) ? sizeOf(pictures.get(id)) : undefined;
      const part = { x: Number(x), y: Number(y), width: Number(w ?? size?.width), height: Number(h ?? size?.height) };
      const { column, row } = cursor();
      placed = placed.filter((item) => item.id !== id || item.row !== row);
      placed.push({ id, column, row, ...grid, part });
    }
  };
  for (const match of output.matchAll(COMMAND)) {
    await write(withCells(output.slice(at, match.index), ids));
    at = match.index + match[0].length;
    const controls = Object.fromEntries(match[1].split(",").map((pair) => pair.split("=")));
    if (open) open.data += match[2] ?? "";
    else if (controls.a === "d") {
      const gone = controls.i;
      placed = gone ? placed.filter(({ id }) => id !== gone) : [];
      if (gone) pictures.delete(gone);
    } else open = { controls, data: match[2] ?? "" };
    if (open && controls.m !== "1") {
      finish(open);
      open = undefined;
    }
  }
  await write(withCells(output.slice(at), ids));
  return { pictures, grids, ids, placed, sizeOf: (id) => sizeOf(pictures.get(id)) };
}

/** The cells of pictures as one private character each; \`ids\` learns which picture a color stands for. */
function withCells(output, ids) {
  return output.replace(LINKS, "").replace(PLACEHOLDERS, (_all, red, green, blue, cells) => {
    const color = (Number(red) << 16) | (Number(green) << 8) | Number(blue);
    const shown = cells.match(/\u{10eeee}\p{M}*/gu).map((cell) => {
      const [, row, column, high] = Array.from(cell).map((mark) => MARKS.get(mark));
      ids.set(color, String(color + (high ?? 0) * 2 ** 24));
      return String.fromCodePoint(CELLS + row * COLUMNS + column);
    });
    return `\x1b[38;2;${red};${green};${blue}m${shown.join("")}`;
  });
}

/** The part of its picture a cell shows; undefined for a cell with text. */
export function pictureCell(text) {
  const code = (text.codePointAt(0) ?? 0) - CELLS;
  return code >= 0 ? { row: Math.trunc(code / COLUMNS), column: code % COLUMNS } : undefined;
}
