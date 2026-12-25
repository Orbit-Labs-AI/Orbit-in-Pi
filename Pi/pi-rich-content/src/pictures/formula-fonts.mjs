import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";
import katex from "katex";
import katexMetrics from "katex/src/fontMetricsData.js";
import { ByteCache } from "../files/byte-cache.mjs";
import { fontFor, SQUARE } from "./system-fonts.mjs";

const KATEX_FONTS = join(dirname(fileURLToPath(import.meta.resolve("katex"))), "fonts");
/** Outlines are drawn at this size, so a unit is a thousandth of an em, as in KaTeX's own drawings. */
export const UNITS = 1000;
/** How far lines with ideographs reach, whatever the ink of the single one, so that they keep the same distance. */
const SQUARE_REACH = { height: 0.86, depth: 0.12 };
const isSquare = (text) => SQUARE.test(text) && Array.from(text).length === 1;

const entities = (text) => Array.from(text, (char) => `&#x${char.codePointAt(0).toString(16)};`).join("");

/** The ink of an outline: left, top, right and bottom. */
function inkOf(d) {
  const numbers = (d.match(/-?\d+/gu) ?? []).map(Number);
  const xs = numbers.filter((_, index) => index % 2 === 0);
  const ys = numbers.filter((_, index) => index % 2 === 1);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/**
 * Lets resvg shape texts in one face and turn them into paths. The underline is a rectangle over the exact advance,
 * which resvg tells in no other way.
 */
function outlines(texts, { file, family, bold = false, italic = false }, gap = 0) {
  const look = `font-size="${UNITS}" font-family="${family}" font-weight="${bold ? 700 : 400}" font-style="${italic ? "italic" : "normal"}"`;
  const body = texts.map((text, index) => `<text id="t${index}">${entities(text)}</text>`).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><g ${look} letter-spacing="${gap}" text-decoration="underline">${body}</g></svg>`;
  const drawn = new Resvg(svg, { font: { loadSystemFonts: false, fontFiles: [file] } })
    .toString()
    .replace(/-?\d+\.\d+/gu, (value) => String(Math.round(Number(value))));
  const groups = new Map(
    Array.from(drawn.matchAll(/<g id="t(\d+)">([\s\S]*?)<\/g>/gu), ([, index, paths]) => [Number(index), paths]),
  );
  return texts.map((_text, index) => {
    const [underline = "", ...paths] = Array.from(groups.get(index)?.matchAll(/ d="([^"]*)"/gu) ?? [], ([, d]) => d);
    // A font of colored pictures, such as emoji, has nothing but points to mark their corners.
    const d = paths.join("").replace(/M (\S+ \S+) L \1 Z ?/gu, "");
    return { d, width: Number(/^M \S+ \S+ L (\S+)/u.exec(underline)?.[1] ?? 0), ink: inkOf(d) };
  });
}

const moved = (d, right) => d.replace(/(-?\d+) (-?\d+)/gu, (_pair, x, y) => `${Number(x) + right} ${y}`);

/** The signs of Indian scripts and their relatives that join a letter to the next one. */
const VIRAMAS = "\u094d\u09cd\u0a4d\u0acd\u0b4d\u0bcd\u0c4d\u0ccd\u0d4d\u0dca\u1039\u17d2";
const JOINING = new RegExp(`[${VIRAMAS}]\\u200d?$`, "u");
/** Text whose syllables can have several glyphs in a row: letters joined so, and signs that take room beside one. */
const SYLLABIC = new RegExp(`[\\p{Mc}\\u0e33\\u0eb3${VIRAMAS}]`, "u");
const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });

function syllablesOf(text) {
  const syllables = [];
  for (const { segment } of graphemes.segment(text)) {
    if (JOINING.test(syllables.at(-1) ?? "")) syllables[syllables.length - 1] += segment;
    else syllables.push(segment);
  }
  return syllables;
}

/**
 * Words of syllables, such as Hindi. resvg gives a syllable the width of its widest glyph and would set the next one
 * over the others. If its ink reaches well beyond that, it ends behind its ink, as far away as its last letter does.
 */
function words(texts, font) {
  const parts = texts.map(syllablesOf);
  const syllables = [...new Set(parts.flat())];
  const letters = syllables.map((syllable) => syllable.match(/\P{M}/gu)?.at(-1) ?? syllable);
  const drawn = outlines([...syllables, ...letters], font);
  const glyphs = new Map(
    syllables.map((syllable, index) => {
      const [{ d, width, ink }, letter] = [drawn[index], drawn[syllables.length + index]];
      const own = ink[2] > width + 0.1 * UNITS ? ink[2] + letter.width - letter.ink[2] : width;
      return [syllable, { d, width: own }];
    }),
  );
  return parts.map((part) => {
    let width = 0;
    const shapes = part.map((syllable) => {
      const glyph = glyphs.get(syllable);
      width += glyph.width;
      return moved(glyph.d, width - glyph.width);
    });
    const d = shapes.join("");
    return { d, width, ink: inkOf(d) };
  });
}

/**
 * Ideographs are equally wide, so one text with gaps can be cut into them again. For every text and every glyph resvg
 * reads the whole file anew, and a Songti has 67 MB.
 */
function squares(chars, font) {
  const [{ d, width }] = outlines([chars.join("")], font, UNITS);
  if (Math.abs(width - (2 * chars.length - 1) * UNITS) > 2 * chars.length) return outlines(chars, font);
  const parts = chars.map(() => "");
  for (const contour of d.match(/M[^M]*/gu) ?? []) {
    const [left, , right] = inkOf(contour);
    const index = Math.floor((left + right) / 4 / UNITS + 0.25);
    parts[index] += moved(contour, -2 * UNITS * index);
  }
  return parts.map((part) => ({ d: part, width: UNITS, ink: inkOf(part) }));
}

/** Bold Fraktur and calligraphic letters have no metrics of their own; they are the characters of the regular ones. */
const metricsOf = (face) =>
  katexMetrics[face] ?? katexMetrics[face.replace(/(?<=^(?:Fraktur|Caligraphic)-)Bold$/u, "Regular")];

/** The face of KaTeX's fonts that has a character: as asked for, else another of its family, else a main one. */
function katexFace(char, { family, weight, slant }) {
  const own = [weight + slant, weight, slant, "Regular"].filter(Boolean).map((face) => `${family}-${face}`);
  return [...own, "Main-Regular", "Math-Italic", "AMS-Regular"].find((face) => metricsOf(face)?.[char.codePointAt(0)]);
}

const katexGlyphs = new Map();
const systemGlyphs = new ByteCache(4096, 8_000_000);
/** Different texts one formula may take from fonts of the system. More would take seconds, for a line nobody can read. */
const MAX_TEXTS = 256;
const keyOf = ({ face, text }) => `${face} ${text}`;

function loadKatexFace(face, texts) {
  const [family, look] = face.split("-");
  const font = {
    file: join(KATEX_FONTS, `KaTeX_${face}.ttf`),
    family: `KaTeX_${family}`,
    bold: look.includes("Bold"),
    italic: look.includes("Italic"),
  };
  const drawn = outlines(texts, font);
  texts.forEach((text, index) => katexGlyphs.set(keyOf({ face, text }), drawn[index]));
}

function loadSystemFace(face, texts) {
  const bold = face === "system bold";
  const setter = (text) => (isSquare(text) ? squares : SYLLABIC.test(text) ? words : outlines);
  for (const [font, some] of Map.groupBy(texts, (text) => fontFor(text, bold)))
    for (const [set, alike] of Map.groupBy(some, setter)) {
      const drawn = font ? set(alike, { ...font, bold }) : [];
      for (const [index, text] of alike.entries()) {
        const glyph = drawn[index]?.d || !text.trim() ? drawn[index] : undefined;
        systemGlyphs.set(keyOf({ face, text }), glyph, 64 + 2 * (glyph?.d.length ?? 0));
      }
    }
}

const LEFTWARDS = "\\p{Script=Hebrew}\\p{Script=Arabic}\\p{Script=Syriac}\\p{Script=Thaana}\\p{Script=Nko}";
/** Words read from right to left, with what stands between them and the numbers behind them. */
const PHRASE = new RegExp(`([${LEFTWARDS}](?:[${LEFTWARDS}\\P{L}]*[${LEFTWARDS}\\p{M}\\p{N}])?)`, "u");

/**
 * The pieces a text is set from: characters of KaTeX's fonts, and what only a font of the system can have. Letters of
 * a script stay together there, since some join, and only a whole phrase from right to left has its words in order.
 */
export function piecesOf(text, style) {
  const pieces = [];
  const system = style.weight ? "system bold" : "system";
  let run = "";
  const finish = () => {
    if (/\P{Default_Ignorable_Code_Point}/u.test(run)) pieces.push({ face: system, text: run });
    run = "";
  };
  for (const [index, part] of text.split(PHRASE).entries()) {
    if (index % 2) {
      pieces.push({ face: system, text: part });
      continue;
    }
    for (const char of part) {
      const face = katexFace(char, style);
      const alone = face || SQUARE.test(char) || /[\p{S}\p{N}\p{P}]/u.test(char);
      if (alone) finish();
      if (face) pieces.push({ face, text: char });
      else run += char;
      if (alone) finish();
    }
    finish();
  }
  return pieces;
}

/** The double-struck 1 of an indicator function. KaTeX's blackboard letters have none, and it would set a plain 1. */
const ONE =
  "M92 0L472 0L472 -36L382 -36L382 -666L334 -666Q290 -588 118 -566L118 -530Q178 -532 218 -548L218 -36L92 -36ZM254 -36L254 -564Q312 -590 346 -632L346 -36Z";
katexMetrics["AMS-Regular"]["1".charCodeAt(0)] = [0, 0.666, 0, 0, 0.556];
katex.__setFontMetrics("AMS-Regular", katexMetrics["AMS-Regular"]);
katexGlyphs.set("AMS-Regular 1", { d: ONE, width: 556, ink: inkOf(ONE) });

const isSystem = ({ face }) => face.startsWith("system");
const entryOf = (piece) => {
  if (isSystem(piece)) return systemGlyphs.entry(keyOf(piece));
  const value = katexGlyphs.get(keyOf(piece));
  return value && { value };
};

// KaTeX stacks fractions and scripts by the height of their characters, and knows none outside its fonts.
const extended = Object.keys(katexMetrics)
  .filter((face) => /^(?:Main|SansSerif|Typewriter)-/u.test(face))
  .map((face) => {
    const metrics = { ...katexMetrics[face] };
    katex.__setFontMetrics(face, metrics);
    return { metrics, own: katexMetrics[face] };
  });

/**
 * Tells KaTeX how far the characters of a formula reach: each as far as the tallest text it is in, since marks pile
 * up. Only this formula counts, or it would look different after others. True if KaTeX was told something else before.
 */
function introduce(pieces) {
  const reach = new Map();
  for (const piece of pieces) {
    const { width, ink } = glyphOf(piece);
    const own = { height: Math.max(0, -ink[1] / UNITS), depth: Math.max(0, ink[3] / UNITS) };
    const { height, depth } = isSquare(piece.text) ? SQUARE_REACH : own;
    for (const char of piece.text) {
      const code = char.charCodeAt(0);
      const [below, above] = reach.get(code) ?? [0, 0];
      reach.set(code, [Math.max(below, depth), Math.max(above, height), 0, 0, width / UNITS]);
    }
  }
  let news = false;
  for (const [code, told] of reach)
    for (const { metrics, own } of extended) {
      if (own[code] || String(metrics[code]) === String(told)) continue;
      metrics[code] = told;
      news = true;
    }
  return news;
}

/**
 * Draws the outlines that are missing, all those of a face at once. True if KaTeX has learned how tall the characters
 * of this formula are, so that a tree it built before stands on wrong heights.
 */
export function loadGlyphs(pieces) {
  const missing = new Map();
  for (const piece of pieces) {
    if (entryOf(piece)) continue;
    if (!missing.has(piece.face)) missing.set(piece.face, new Set());
    missing.get(piece.face).add(piece.text);
  }
  for (const [face, texts] of missing) {
    if (texts.size > MAX_TEXTS && isSystem({ face })) throw new Error("Formula has too many characters.");
    (isSystem({ face }) ? loadSystemFace : loadKatexFace)(face, [...texts]);
  }
  return introduce(pieces.filter(isSystem));
}

export function glyphOf(piece) {
  const glyph = entryOf(piece)?.value;
  if (!glyph) throw new Error("Formula needs an unavailable font.");
  return glyph;
}
