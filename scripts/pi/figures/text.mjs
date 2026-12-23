/** XML escaping, bilingual text selection, text measurement and line wrapping. */

const MIN_LAST_LINE_CHARS = 4;

export function esc(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** Resolves a plain string or a bilingual { en, zh } object for the requested locale ("en" or "zh-CN"). */
export function pick(value, locale) {
  if (value === undefined || value === null) return "";
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (typeof value === "object") {
    const key = locale === "zh-CN" ? "zh" : "en";
    const found = value[locale] ?? value[key];
    if (typeof found === "string") return found;
    throw new Error(`Missing ${locale} string in bilingual text: ${JSON.stringify(value)}`);
  }
  return String(value);
}

const WIDE_RE =
  /[\u1100-\u115f\u2e80-\u303e\u3040-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe6f\uff00-\uff60\uffe0-\uffe6]/;

/** Widths of the characters from space to tilde in hundredths of an em: the system font of macOS at 14 px. */
const widths = (list) => list.split(" ").map(Number);
const REGULAR = widths(
  "27 30 47 62 62 91 70 29 37 37 46 62 29 46 29 29 62 45 59 62 63 61 63 56 63 63 29 29 62 62 62 50 91 66 65 71 72 58 56 " +
    "74 73 26 53 65 56 86 73 76 62 76 64 63 62 73 66 96 67 64 65 37 29 37 62 57 49 54 60 55 60 56 35 60 58 24 24 53 24 86 " +
    "57 58 60 60 37 51 35 57 53 76 51 53 53 37 25 37 62",
);
const SEMIBOLD = widths(
  "25 33 53 65 65 99 72 32 40 40 47 65 32 47 32 31 66 48 62 64 66 64 66 58 66 66 32 32 65 65 65 53 91 70 67 72 73 60 58 " +
    "75 76 29 57 68 58 88 75 77 65 77 67 65 64 74 69 98 70 68 66 40 31 40 65 60 49 57 63 57 63 58 38 62 61 26 26 57 27 90 " +
    "60 60 62 62 41 54 39 60 56 81 55 57 55 40 27 40 65",
);
const SIGNS = new Map([..."·’…→–—‹›×✓"].map((sign, index) => [sign, [29, 29, 79, 90, 57, 86, 43, 43, 62, 86][index]]));
const OTHER_SIGN = 75;
const MONO = 60;

/** The width of a line in CSS pixels. Other systems have fonts up to a few percent wider: see `assertFitsWidth`. */
export function measureText(text, fontSize = 14, { mono = false, bold = false } = {}) {
  let units = 0;
  for (const ch of String(text)) {
    if (WIDE_RE.test(ch)) units += 100;
    else if (mono) units += MONO;
    else units += (bold ? SEMIBOLD : REGULAR)[ch.codePointAt(0) - 32] ?? SIGNS.get(ch) ?? OTHER_SIGN;
  }
  return (units * fontSize) / 100;
}

const NO_LINE_START = /^[.,;:!?)\]}，。；：！？、）》」』】]/;

/** Counts visible characters (Unicode code points excluding whitespace). */
const visibleChars = (text) => [...text.replace(/\s+/g, "")].length;

/** Refuses wrapped paragraphs whose trailing line has fewer than 4 visible characters (orphan/widow line). */
function assertNoWidow(lines, sourceText, figure) {
  if (!figure || lines.length <= 1) return;
  const last = lines.at(-1).trim();
  if (visibleChars(last) < MIN_LAST_LINE_CHARS) {
    throw new Error(
      `${figure}: wrapped line leaves fewer than ${MIN_LAST_LINE_CHARS} characters ("${last}") in ${JSON.stringify(sourceText)}`,
    );
  }
}

/** Splits text into lines that fit within maxWidth, preserving explicit newlines and breaking CJK cleanly. */
export function wrapText(text, maxWidth, fontSize = 14, options = {}) {
  const out = [];
  for (const paragraph of String(text).split("\n")) {
    if (!paragraph.trim()) {
      out.push("");
      continue;
    }
    const lines = [];
    let current = "";
    for (const token of tokenize(paragraph)) {
      const candidate = current ? current + token : token.trimStart();
      if (!current || measureText(candidate.trimEnd(), fontSize, options) <= maxWidth) {
        current = candidate;
      } else {
        lines.push(current.trimEnd());
        current = token.trimStart();
      }
    }
    if (current) lines.push(current.trimEnd());
    assertNoWidow(lines, paragraph, options.figure);
    out.push(...lines);
  }
  return out;
}

function tokenize(line) {
  const tokens = [];
  let buf = "";
  const flush = () => {
    if (buf) tokens.push(buf);
    buf = "";
  };
  for (const ch of line) {
    if (NO_LINE_START.test(ch)) {
      if (buf || !tokens.length) buf += ch;
      else tokens[tokens.length - 1] += ch;
      if (WIDE_RE.test(ch)) flush();
    } else if (WIDE_RE.test(ch)) {
      flush();
      tokens.push(ch);
    } else {
      buf += ch;
      if (ch === " ") flush();
    }
  }
  flush();
  return tokens;
}
