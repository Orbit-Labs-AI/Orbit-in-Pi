import { plainText } from "../text.ts";

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

type Ranges = readonly (readonly [first: number, last: number])[];

const ZERO_WIDTH: Ranges = [
  [0x0000, 0x001f],
  [0x007f, 0x009f],
  [0x00ad, 0x00ad],
  [0x0300, 0x036f],
  [0x1ab0, 0x1aff],
  [0x1dc0, 0x1dff],
  [0x200b, 0x200f],
  [0x202a, 0x202e],
  [0x2060, 0x206f],
  [0x20d0, 0x20ff],
  [0xfe00, 0xfe0f],
  [0xfe20, 0xfe2f],
  [0xfeff, 0xfeff],
  [0xe0100, 0xe01ef],
];

const WIDE: Ranges = [
  [0x1100, 0x115f],
  [0x2329, 0x232a],
  [0x2630, 0x2637],
  [0x268a, 0x268f],
  [0x2e80, 0x303e],
  [0x3040, 0x3247],
  [0x3250, 0xa4cf],
  [0xa960, 0xa97c],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe10, 0xfe19],
  [0xfe30, 0xfe6f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
  [0x16fe0, 0x1b2fb],
  [0x1d300, 0x1d376],
  [0x1f1e6, 0x1f265],
  [0x20000, 0x3fffd],
];

/** What always stands alone: letters with accents, arrows, and the signs that lists, bars and charts are drawn with. */
const SINGLE: Ranges = [
  [0x00a0, 0x00ac],
  [0x00ae, 0x02ff],
  [0x2010, 0x2027],
  [0x2030, 0x205e],
  [0x2190, 0x22ff],
  [0x232b, 0x23e8],
  [0x2500, 0x25fc],
  [0x2694, 0x26a0],
  [0x2713, 0x2727],
];
const DOUBLE: Ranges = [
  [0x3001, 0x3029],
  [0x3041, 0x3096],
  [0x30a1, 0x30fa],
  [0x4e00, 0x9fff],
  [0xac00, 0xd7a3],
  [0xff01, 0xff60],
];

const JOINED_JAMO: Ranges = [
  [0x1160, 0x11ff],
  [0xd7b0, 0xd7fb],
];
const PICTOGRAPH = /^[\p{Emoji_Presentation}\p{Regional_Indicator}]/u;

function within(code: number, ranges: Ranges): boolean {
  for (const [first, last] of ranges) {
    if (code < first) return false;
    if (code <= last) return true;
  }
  return false;
}

function codePointWidth(char: string): number {
  const code = char.codePointAt(0) ?? 0;
  if (within(code, ZERO_WIDTH)) return 0;
  return within(code, WIDE) || PICTOGRAPH.test(char) ? 2 : 1;
}

function clusterWidth(cluster: string): number {
  if (cluster.length === 1) return codePointWidth(cluster);
  const [first = "", ...others] = cluster;
  if (PICTOGRAPH.test(first) || (cluster.includes("\ufe0f") && codePointWidth(first))) return 2;
  const joined = others.filter((char) => !within(char.codePointAt(0) ?? 0, JOINED_JAMO));
  return joined.reduce((sum, char) => sum + codePointWidth(char), codePointWidth(first));
}

/** The width of a text whose characters all stand alone; -1 where marks, joiners or pictographs need more care. */
function simpleWidth(text: string): number {
  let width = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if ((code >= 0x20 && code <= 0x7e) || (code < 0x3000 && within(code, SINGLE))) width += 1;
    else if (within(code, DOUBLE)) width += 2;
    else return -1;
  }
  return width;
}

function* clusters(text: string): Generator<readonly [cluster: string, width: number]> {
  for (const { segment } of GRAPHEMES.segment(text)) yield [segment, clusterWidth(segment)];
}

/** Where the character begins that is at this index, which may be the middle of a pair or of a joined pictograph. */
export function characterAt(text: string, index: number): number {
  const from = Math.max(0, index - 64);
  return from + (GRAPHEMES.segment(text.slice(from, index + 64)).containing(index - from)?.index ?? 0);
}

/** Styles, links and Pi's mark for the cursor: they take no cell. */
const UNSEEN = /(\x1b(?:\[[0-?]*[ -/]*[@-~]|[\]_][^\x07\x1b]*(?:\x07|\x1b\\)))/g;

/** Terminal cells of a line, styles aside. Never fewer than Pi counts: a row that is too wide would lose its end. */
export function cellWidth(line: string): number {
  const text = line.includes("\x1b") ? line.replace(UNSEEN, "") : line;
  const simple = simpleWidth(text);
  if (simple >= 0) return simple;
  let width = 0;
  for (const [, cells] of clusters(text)) width += cells;
  return width;
}

function take(parts: Iterable<readonly [string, number]>, room: number): string[] {
  const taken: string[] = [];
  let used = 0;
  for (const [part, cells] of parts) {
    if (used + cells > room) break;
    taken.push(part);
    used += cells;
  }
  return taken;
}

/** A line that may be styled, without what is beyond the last cell. */
export function clip(line: string, width: number): string {
  if (width <= 0) return "";
  if (cellWidth(line) <= width) return line;
  let left = width;
  // Every second part is one of those that take no cell.
  const parts = line.split(UNSEEN).map((part, index) => {
    if (index % 2 || !left) return index % 2 ? part : "";
    const text = take(clusters(part), left).join("");
    left = text === part ? left - cellWidth(text) : 0;
    return text;
  });
  return parts.join("");
}

/** Plain text without its middle where it is too long: names that begin alike often differ at the end. */
export function shorten(text: string, width: number): string {
  if (cellWidth(text) <= width) return text;
  if (width < 2) return clip("…", width);
  const parts = [...clusters(text)];
  const end = width < 8 ? 0 : Math.floor((width - 1) / 2);
  const last = take(parts.toReversed(), end).toReversed().join("");
  return `${take(parts, width - 1 - cellWidth(last)).join("")}…${last}`;
}

export function pad(line: string, width: number, align: "left" | "right" = "left"): string {
  const blank = " ".repeat(Math.max(0, width - cellWidth(line)));
  return align === "right" ? blank + line : line + blank;
}

const CJK = "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}";
/** Blanks, one CJK character with the punctuation that has to stay beside it, or a word. */
const TOKENS = new RegExp(
  ` +|[（「『【《〈“‘]*[${CJK}][、。，．：；！？）」』】》〉”’…]*|(?:[^ ${CJK}（「『【《〈“‘]|[（「『【《〈“‘](?![${CJK}]))+`,
  "gu",
);

/** One line of plain text in as many rows as it takes. Where it began with blanks, its other rows do too. */
export function wrapLine(line: string, width: number): string[] {
  const room = Math.max(1, width);
  if (cellWidth(line) <= room) return [line];
  const indent = Math.min(/^ */.exec(line)?.[0].length ?? 0, room >> 1);
  const rows: string[] = [];
  let row = "";
  let used = 0;
  const start = (): void => {
    rows.push(row.trimEnd());
    row = " ".repeat(indent);
    used = indent;
  };
  for (const [token] of line.matchAll(TOKENS)) {
    const cells = cellWidth(token);
    const isBlank = token.startsWith(" ");
    if (used + cells <= room) {
      row += token;
      used += cells;
      continue;
    }
    if (isBlank && !row) {
      row = " ".repeat(indent);
      used = indent;
      continue;
    }
    if (isBlank) {
      start();
      continue;
    }
    // A word longer than a row fills what is left of this one, unless little is.
    const isLong = cells > room - indent;
    if (used > indent && (!isLong || used > room >> 1)) start();
    for (const [cluster, size] of clusters(token)) {
      if (used + size > room && used > indent) start();
      row += cluster;
      used += size;
    }
  }
  if (row.trim() || !rows.length) rows.push(row.trimEnd());
  return rows;
}

/** Beginning and end of a text that is far longer than its room, so that a drawing never works through all of it. */
export function excerpt(text: string, cells: number): string {
  return text.length > cells * 4 ? `${text.slice(0, cells * 2)}…${text.slice(-cells * 2)}` : text;
}

/** One line of plain text in so many rows at most: a longer one loses its middle. */
export function wrapWithin(line: string, width: number, most: number): string[] {
  const text = excerpt(line, Math.max(1, width) * most);
  let rows = wrapLine(text, width);
  for (let cells = width * most; rows.length > most && cells > 0; cells -= Math.ceil(width / 4))
    rows = wrapLine(shorten(text, cells), width);
  return rows.slice(0, most);
}

/** Text somebody else chose, made safe for a terminal, in rows of this width. */
export function wrapText(text: string, width: number): string[] {
  return plainText(text)
    .replaceAll("\t", "   ")
    .split("\n")
    .flatMap((line) => wrapLine(line, width));
}
