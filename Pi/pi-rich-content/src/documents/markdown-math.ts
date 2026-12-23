import type { TokenizerAndRendererExtension } from "marked";

function displayMathToken(source: string): { type: "displayMath"; raw: string; text: string } | undefined {
  const match =
    /^ {0,3}\$\$[ \t]*(?:\n)?([\s\S]+?)\$\$[ \t]*(?:\n|$)/.exec(source) ??
    /^ {0,3}\\\[[ \t]*(?:\n)?([\s\S]+?)\\\][ \t]*(?:\n|$)/.exec(source);
  return match ? { type: "displayMath", raw: match[0], text: match[1] ?? "" } : undefined;
}

/** $$, \( and \[ open inline math, and so does a $ followed by neither space nor another $. */
function inlineOpening(source: string): string | undefined {
  if (source.startsWith("$$")) return "$$";
  if (source.startsWith("\\(")) return "\\(";
  if (source.startsWith("\\[")) return "\\[";
  return /^\$[^\s$]/.test(source) ? "$" : undefined;
}

const CLOSING = new Map([
  ["$$", "$$"],
  ["$", "$"],
  ["\\(", "\\)"],
  ["\\[", "\\]"],
]);

/** The first closing delimiter that an even run of backslashes leaves unescaped, or -1. */
function closingIndex(source: string, closing: string, from: number): number {
  let end = source.indexOf(closing, from);
  while (end >= 0) {
    let slashes = 0;
    for (let i = end - 1; i >= 0 && source[i] === "\\"; i--) slashes++;
    if (slashes % 2 === 0) break;
    end = source.indexOf(closing, end + closing.length);
  }
  return end;
}

/** A $ pair is prose, not math: its content ends in a space, a digit follows (a price),
 * or an all-caps identifier is followed by a word (a shell variable). */
function proseDollars(text: string, after: string): boolean {
  return (
    /\s$/.test(text) ||
    /^\d/.test(after) ||
    (/^[A-Z_][A-Z0-9_]*(?:[^A-Za-z0-9_\s])?$/.test(text) && /^[A-Za-z_]/.test(after))
  );
}

function inlineMathToken(source: string): { type: "inlineMath"; raw: string; text: string } | undefined {
  const opening = inlineOpening(source);
  const closing = opening === undefined ? undefined : CLOSING.get(opening);
  if (opening === undefined || closing === undefined) return undefined;
  const end = closingIndex(source, closing, opening.length);
  if (end < 0) return undefined;
  const text = source.slice(opening.length, end);
  const after = source.slice(end + closing.length);
  if (!text || /[\n`]/.test(text) || (opening === "$" && proseDollars(text, after))) return undefined;
  return { type: "inlineMath", raw: source.slice(0, end + closing.length), text };
}

export function mathExtensions(render: (source: string, display: boolean) => string): TokenizerAndRendererExtension[] {
  return [
    {
      name: "displayMath",
      level: "block",
      start: (source) => /(?:^|\n) {0,3}(?:\$\$|\\\[)/.exec(source)?.index,
      tokenizer: displayMathToken,
      renderer: (token) => render(String(token.text), true),
    },
    {
      name: "inlineMath",
      level: "inline",
      start: (source) => /\$|\\\(|\\\[/.exec(source)?.index,
      tokenizer: inlineMathToken,
      renderer: (token) => render(String(token.text), false),
    },
  ];
}
