import { closeSync, openSync, readdirSync, readSync } from "node:fs";
import { homedir, platform } from "node:os";
import { basename, join } from "node:path";

/** Ideographs, kana, Hangul and their punctuation: each fills a square and joins no other. */
export const SQUARE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Bopomofo}\p{Script=Hangul}\u3000-\u303f\uff01-\uff60\uffe0-\uffe6]/u;

/**
 * Faces that go with Computer Modern, the best first: a Songti beside its roman letters, then other serifs. The file
 * name finds a face, the family name picks it out of a collection. Any other font follows after these.
 */
const SQUARES = [
  [/^Songti\./iu, "Songti SC"],
  [/^NotoSerif(?:CJK(?:sc)?|SC)\b/iu, "Noto Serif CJK SC, Noto Serif SC"],
  [/^SourceHanSerif(?:SC|CN)?\b/iu, "Source Han Serif SC, Source Han Serif CN, Source Han Serif"],
  [/^simsun\./iu, "SimSun"],
  [/^(?:FandolSong|uming)\b/iu, "FandolSong, AR PL UMing CN"],
  [/^(?:NotoSans(?:CJK(?:sc)?|SC)|SourceHanSans(?:SC|CN)?)\b/iu, "Noto Sans CJK SC, Noto Sans SC, Source Han Sans SC"],
  [/^(?:msyh(?:bd)?|wqy-\w+)\./iu, "Microsoft YaHei, WenQuanYi Micro Hei, WenQuanYi Zen Hei"],
  [/^(?:AppleMyungjo|batang|NanumMyeongjo)/iu, "AppleMyungjo, Batang, NanumMyeongjo"],
];
const LETTERS = [
  [/^cmun(?:rm|bx)\./iu, "CMU Serif"],
  [/^(?:Times New Roman|times(?:bd)?\.ttf)/iu, "Times New Roman"],
  [/^STIXTwoText\b/iu, "STIX Two Text"],
  [/^LiberationSerif\b/iu, "Liberation Serif"],
  [/^NotoSerif\b/iu, "Noto Serif"],
  [/^DejaVuSerif\b/iu, "DejaVu Serif"],
  [/^FreeSerif/iu, "FreeSerif"],
];
const SERIF = /serif|times|roman|song|ming|mincho|明朝|myungjo|myeongjo|batang/iu;
const HEAVY = /bold|bd\.|bx\.|W[6-9]\b/iu;
const STYLED =
  /italic|oblique|light|thin|medium|semi|demi|extra|ultra|black|cond|narrow|mono|round|display|caption|emoji|W[0-24579]\b/iu;

export function fontFolders(system = platform(), env = process.env, home = homedir()) {
  if (system === "darwin") return ["/System/Library/Fonts", "/Library/Fonts", join(home, "Library/Fonts")];
  if (system === "win32")
    return [join(env.WINDIR ?? "C:\\Windows", "Fonts"), join(env.LOCALAPPDATA ?? home, "Microsoft/Windows/Fonts")];
  const shared = (env.XDG_DATA_DIRS || "/usr/local/share:/usr/share").split(":");
  return [...shared, env.XDG_DATA_HOME || join(home, ".local/share")]
    .map((folder) => join(folder, "fonts"))
    .concat(join(home, ".fonts"), "/run/current-system/sw/share/X11/fonts");
}

function filesIn(folder) {
  try {
    return readdirSync(folder, { recursive: true }).map((name) => join(folder, name));
  } catch {
    return []; // Not every system has every folder.
  }
}

/** The first and the last character of each range in a cmap table: format 12, or format 4 for the first 65,536. */
function rangesIn(cmap) {
  const tables = Array.from({ length: cmap.readUInt16BE(2) }, (_, i) => cmap.readUInt32BE(8 + 8 * i));
  const [long, short] = [12, 4].map((format) => tables.find((at) => cmap.readUInt16BE(at) === format));
  if (long !== undefined) {
    const ends = Array.from({ length: cmap.readUInt32BE(long + 12) }, (_, i) => long + 16 + 12 * i);
    return Uint32Array.from(ends.flatMap((at) => [cmap.readUInt32BE(at), cmap.readUInt32BE(at + 4)]));
  }
  if (short === undefined) return new Uint32Array();
  const size = cmap.readUInt16BE(short + 6);
  const ends = Array.from({ length: size / 2 }, (_, i) => short + 14 + 2 * i);
  return Uint32Array.from(ends.flatMap((at) => [cmap.readUInt16BE(at + 2 + size), cmap.readUInt16BE(at)]));
}

/** The ranges of characters a font file has. In a collection some faces have only a part of the others. */
export function charactersOf(file) {
  const handle = openSync(file, "r");
  try {
    const read = (at, length) => {
      const bytes = Buffer.alloc(length);
      readSync(handle, bytes, 0, length, at);
      return bytes;
    };
    const start = read(0, 12);
    const count = start.toString("latin1", 0, 4) === "ttcf" ? start.readUInt32BE(8) : 0;
    const offsets = read(12, 4 * count);
    const faces = Array.from({ length: count || 1 }, (_, face) => {
      const at = count ? offsets.readUInt32BE(4 * face) : 0;
      const tables = read(at + 12, 16 * read(at + 4, 2).readUInt16BE(0));
      const cmap = tables.indexOf("cmap", 0, "latin1");
      return cmap < 0
        ? new Uint32Array()
        : rangesIn(read(tables.readUInt32BE(cmap + 8), tables.readUInt32BE(cmap + 12)));
    });
    const sizes = faces.map((ranges) => ranges.reduce((sum, code, index) => sum + (index % 2 ? code + 1 : -code), 0));
    return faces[sizes.findIndex((size) => 2 * size >= Math.max(...sizes))];
  } catch {
    return new Uint32Array(); // What is no font has no characters.
  } finally {
    closeSync(handle);
  }
}

/** The ranges are in order, so half of what is left can be ruled out each time. */
function includes(ranges, code) {
  let [low, high] = [0, ranges.length / 2];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (ranges[2 * middle + 1] < code) low = middle + 1;
    else high = middle;
  }
  return ranges[2 * low] <= code;
}

let files;
const characters = new Map();

/** The font files of this system. The folders are read once, when a formula first needs one, and each file likewise. */
function installed() {
  files ??= fontFolders()
    .flatMap(filesIn)
    .filter((file) => /\.(?:tt[cf]|otf)$/iu.test(file))
    .map((file) => ({
      file,
      has(code) {
        if (!characters.has(file)) characters.set(file, charactersOf(file));
        return includes(characters.get(file), code);
      },
    }));
  return files;
}

const ranked = new Map();

/** Fonts in the order to try them: as listed, then those with serifs, and last the narrow, the light and the slanted. */
function inOrder(fonts, faces, bold) {
  const key = `${faces === SQUARES} ${bold}`;
  if (fonts === files && ranked.has(key)) return ranked.get(key);
  const order = fonts
    .map(({ file, has }) => {
      const name = basename(file);
      const listed = faces.findIndex(([pattern]) => pattern.test(name));
      const place = listed < 0 ? faces.length : listed;
      const rank = [STYLED.test(name), place, HEAVY.test(name) !== bold, !SERIF.test(name)].map(Number);
      return { file, has, family: faces[listed]?.[1] ?? "serif", rank };
    })
    .sort((one, other) => one.rank.reduce((sum, value, index) => sum || value - other.rank[index], 0));
  if (fonts === files) ranked.set(key, order);
  return order;
}

/** The font to set a text in that KaTeX's own fonts lack: one that has all of its characters that can be seen. */
export function fontFor(text, bold, fonts = installed()) {
  const codes = Array.from(text.replace(/\p{Default_Ignorable_Code_Point}/gu, ""), (char) => char.codePointAt(0));
  return inOrder(fonts, SQUARE.test(text) ? SQUARES : LETTERS, bold).find(({ has }) => codes.every(has));
}
