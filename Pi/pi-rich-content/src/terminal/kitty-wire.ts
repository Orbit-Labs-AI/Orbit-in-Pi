// Kitty placeholders wrap as text; an inline graphics APC would make Pi treat the whole row as an image.
// https://sw.kovidgoyal.net/kitty/graphics-protocol/#unicode-placeholders
export const PLACEHOLDER = String.fromCodePoint(0x10_ee_ee);
const CHUNK_SIZE = 4096;

// Kitty's rowcolumn-diacritics.txt, also used by the MIT-licensed pi-math extension.
const DIACRITIC_CODE_POINTS = [
  0x305, 0x30d, 0x30e, 0x310, 0x312, 0x33d, 0x33e, 0x33f, 0x346, 0x34a, 0x34b, 0x34c, 0x350, 0x351, 0x352, 0x357, 0x35b,
  0x363, 0x364, 0x365, 0x366, 0x367, 0x368, 0x369, 0x36a, 0x36b, 0x36c, 0x36d, 0x36e, 0x36f, 0x483, 0x484, 0x485, 0x486,
  0x487, 0x592, 0x593, 0x594, 0x595, 0x597, 0x598, 0x599, 0x59c, 0x59d, 0x59e, 0x59f, 0x5a0, 0x5a1, 0x5a8, 0x5a9, 0x5ab,
  0x5ac, 0x5af, 0x5c4, 0x610, 0x611, 0x612, 0x613, 0x614, 0x615, 0x616, 0x617, 0x657, 0x658, 0x659, 0x65a, 0x65b, 0x65d,
  0x65e, 0x6d6, 0x6d7, 0x6d8, 0x6d9, 0x6da, 0x6db, 0x6dc, 0x6df, 0x6e0, 0x6e1, 0x6e2, 0x6e4, 0x6e7, 0x6e8, 0x6eb, 0x6ec,
  0x730, 0x732, 0x733, 0x735, 0x736, 0x73a, 0x73d, 0x73f, 0x740, 0x741, 0x743, 0x745, 0x747, 0x749, 0x74a, 0x7eb, 0x7ec,
  0x7ed, 0x7ee, 0x7ef, 0x7f0, 0x7f1, 0x7f3, 0x816, 0x817, 0x818, 0x819, 0x81b, 0x81c, 0x81d, 0x81e, 0x81f, 0x820, 0x821,
  0x822, 0x823, 0x825, 0x826, 0x827, 0x829, 0x82a, 0x82b, 0x82c, 0x82d, 0x951, 0x953, 0x954, 0xf82, 0xf83, 0xf86, 0xf87,
  0x135d, 0x135e, 0x135f, 0x17dd, 0x193a, 0x1a17, 0x1a75, 0x1a76, 0x1a77, 0x1a78, 0x1a79, 0x1a7a, 0x1a7b, 0x1a7c,
  0x1b6b, 0x1b6d, 0x1b6e, 0x1b6f, 0x1b70, 0x1b71, 0x1b72, 0x1b73, 0x1cd0, 0x1cd1, 0x1cd2, 0x1cda, 0x1cdb, 0x1ce0,
  0x1dc0, 0x1dc1, 0x1dc3, 0x1dc4, 0x1dc5, 0x1dc6, 0x1dc7, 0x1dc8, 0x1dc9, 0x1dcb, 0x1dcc, 0x1dd1, 0x1dd2, 0x1dd3,
  0x1dd4, 0x1dd5, 0x1dd6, 0x1dd7, 0x1dd8, 0x1dd9, 0x1dda, 0x1ddb, 0x1ddc, 0x1ddd, 0x1dde, 0x1ddf, 0x1de0, 0x1de1,
  0x1de2, 0x1de3, 0x1de4, 0x1de5, 0x1de6, 0x1dfe, 0x20d0, 0x20d1, 0x20d4, 0x20d5, 0x20d6, 0x20d7, 0x20db, 0x20dc,
  0x20e1, 0x20e7, 0x20e9, 0x20f0, 0x2cef, 0x2cf0, 0x2cf1, 0x2de0, 0x2de1, 0x2de2, 0x2de3, 0x2de4, 0x2de5, 0x2de6,
  0x2de7, 0x2de8, 0x2de9, 0x2dea, 0x2deb, 0x2dec, 0x2ded, 0x2dee, 0x2def, 0x2df0, 0x2df1, 0x2df2, 0x2df3, 0x2df4,
  0x2df5, 0x2df6, 0x2df7, 0x2df8, 0x2df9, 0x2dfa, 0x2dfb, 0x2dfc, 0x2dfd, 0x2dfe, 0x2dff, 0xa66f, 0xa67c, 0xa67d,
  0xa6f0, 0xa6f1, 0xa8e0, 0xa8e1, 0xa8e2, 0xa8e3, 0xa8e4, 0xa8e5, 0xa8e6, 0xa8e7, 0xa8e8, 0xa8e9, 0xa8ea, 0xa8eb,
  0xa8ec, 0xa8ed, 0xa8ee, 0xa8ef, 0xa8f0, 0xa8f1, 0xaab0, 0xaab2, 0xaab3, 0xaab7, 0xaab8, 0xaabe, 0xaabf, 0xaac1,
  0xfe20, 0xfe21, 0xfe22, 0xfe23, 0xfe24, 0xfe25, 0xfe26, 0x10a0f, 0x10a38, 0x1d185, 0x1d186, 0x1d187, 0x1d188, 0x1d189,
  0x1d1aa, 0x1d1ab, 0x1d1ac, 0x1d1ad, 0x1d242, 0x1d243, 0x1d244,
];

const DIACRITICS = DIACRITIC_CODE_POINTS.map((codePoint) => String.fromCodePoint(codePoint));
/** The cells of one picture in a text without styles, where another one can follow. That begins at its first column. */
export const PICTURE_CELLS = /\u{10EEEE}\p{M}*(?:\u{10EEEE}\p{M}(?!\u0305)\p{M}+)*/gu;
export const MAX_PLACEHOLDER_DIMENSION = DIACRITICS.length;
const MARKS = new Map(DIACRITICS.map((mark, index) => [mark, index]));

export const LOSES_IMAGES = /\x1b\[(?:2J|\?1049[hl])|\x1b_Ga=d,d=A[,\x1b]/;

export function graphicsCommand(controls: string, base64Data: string, continues = false): string {
  const chunks: string[] = [];
  for (let offset = 0; offset < base64Data.length; offset += CHUNK_SIZE) {
    const chunk = base64Data.slice(offset, offset + CHUNK_SIZE);
    const more = continues || offset + CHUNK_SIZE < base64Data.length ? 1 : 0;
    chunks.push(
      offset === 0 && controls ? `\x1b_G${controls},m=${more};${chunk}\x1b\\` : `\x1b_Gm=${more},q=2;${chunk}\x1b\\`,
    );
  }
  return chunks.join("");
}

// The low 24 bits are the text color, the high byte a mark. Pi would misread RGB in SGR 58.
const colored = (id: number, cells: string): string =>
  `\x1b[38;2;${(id >> 16) & 0xff};${(id >> 8) & 0xff};${id & 0xff}m${cells}\x1b[39m`;

function cellsOf(row: number, columns: number, high: number): string {
  let cells = "";
  for (let column = 0; column < columns; column++)
    cells += `${PLACEHOLDER}${DIACRITICS[row]}${DIACRITICS[column]}${DIACRITICS[high]}`;
  return cells;
}

export function placeholderRows(id: number, columns: number, rows: number): string[] {
  return Array.from({ length: rows }, (_, row) => colored(id, cellsOf(row, columns, id >>> 24)));
}

/** A mark that joins the character before it and takes a cell of its own. */
const JOINED_CELL = "\u0903";

/**
 * The rows of a picture while a text is laid out: each is one character, as wide as the picture. So Pi measures, wraps
 * and aligns it like any other, and cannot cut it. Its marks count from one, because Pi takes the mark for zero for a
 * Katakana and would break the line on both sides of it.
 */
export function foldedRows(id: number, columns: number, rows: number): string[] {
  return Array.from({ length: rows }, (_, row) =>
    colored(id, PLACEHOLDER + DIACRITICS[row + 1] + DIACRITICS[(id >>> 24) + 1] + JOINED_CELL.repeat(columns - 1)),
  );
}

const FOLDED = new RegExp(`${PLACEHOLDER}(\\p{M})(\\p{M})(${JOINED_CELL}*)(?!\\p{M})`, "gu");

/** A finished line with the cells of its pictures. */
export function unfolded(line: string): string {
  if (!line.includes(PLACEHOLDER)) return line;
  return line.replace(FOLDED, (folded, row: string, high: string, others: string) => {
    const [fromRow, fromHigh] = [MARKS.get(row), MARKS.get(high)];
    return fromRow && fromHigh ? cellsOf(fromRow - 1, others.length + 1, fromHigh - 1) : folded;
  });
}

/**
 * The cells of a picture behind the last color before them. Where Pi breaks a line it opens the active styles in one
 * sequence, and after them the link the text is in.
 */
export const PLACEHOLDER_RUN =
  /\x1b\[[\d;]*?38;2;(\d+);(\d+);(\d+)[\d;]*m(?:\x1b\[(?![\d;]*38;)[\d;]*m|\x1b\]8;[^\x07\x1b]*(?:\x07|\x1b\\))*(\u{10EEEE}(\p{M})\p{M}(\p{M})(?:\u{10EEEE}\p{M}*)*)/gu;

// A run starts at an exact row of a placement. Its high ID byte is in the third mark, not the color.
export function* placements(line: string) {
  for (const match of line.matchAll(PLACEHOLDER_RUN)) {
    const [run, red, green, blue, cells, row, high] = match;
    yield {
      id: (MARKS.get(high!) ?? 0) * 0x100_0000 + ((Number(red) << 16) | (Number(green) << 8) | Number(blue)),
      row: MARKS.get(row!),
      at: match.index + run.length - cells!.length,
      cells: cells!,
    };
  }
}

export function imageIdAt(
  row: string,
  column?: number,
  widthOf: (text: string) => number = (text) => text.length,
): number | undefined {
  for (const item of placements(row)) {
    if (column === undefined) return item.id;
    const from = widthOf(row.slice(0, item.at));
    if (column >= from && column < from + widthOf(item.cells)) return item.id;
  }
  return undefined;
}

export function markCell(row: string, column: number, mark: string): string {
  const first = row.indexOf(PLACEHOLDER);
  let at = first;
  for (let index = 0; index < column && at >= 0; index++) at = row.indexOf(PLACEHOLDER, at + PLACEHOLDER.length);
  return at < 0 ? row : row.slice(0, at) + mark + row.slice(at);
}

export const imagesIn = (text: string): Set<number> => new Set(Array.from(placements(text), ({ id }) => id));

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export const validId = (id: number): boolean => Number.isSafeInteger(id) && id >= 1 && id <= 0xffff_ffff;

function boundedBase64(data: unknown): data is string {
  return (
    typeof data === "string" &&
    data.length > 0 &&
    data.length <= 2_666_668 &&
    data.length % 4 === 0 &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(data)
  );
}

// Keep worker pixels immutable across cache hits and terminal resends.
export class DeflatedPixels {
  readonly #bytes: Uint8Array;
  readonly width: number;
  readonly height: number;

  constructor(bytes: Uint8Array, width: number, height: number) {
    this.#bytes = bytes;
    this.width = width;
    this.height = height;
    Object.freeze(this);
  }

  get length() {
    return this.#bytes.byteLength;
  }

  base64() {
    return Buffer.from(this.#bytes.buffer, this.#bytes.byteOffset, this.length).toString("base64");
  }
}

export function pixelCount(data: string | DeflatedPixels): number | undefined {
  if (data instanceof DeflatedPixels) {
    if (data.length < 1 || data.length > 2_000_000 || !Number.isInteger(data.width) || !Number.isInteger(data.height))
      return;
    return boundedPixels(data.width, data.height);
  }
  if (!boundedBase64(data)) return undefined;
  const head = Buffer.from(data.slice(0, 44), "base64");
  if (
    head.length < 24 ||
    !head.subarray(0, 8).equals(PNG_SIGNATURE) ||
    head.readUInt32BE(8) !== 13 ||
    head.subarray(12, 16).toString() !== "IHDR"
  )
    return undefined;
  return boundedPixels(head.readUInt32BE(16), head.readUInt32BE(20));
}

function boundedPixels(width: number, height: number) {
  const pixels = width * height;
  return width < 1 || height < 1 || width > 4096 || height > 4096 || pixels > 4_000_000 ? undefined : pixels;
}
