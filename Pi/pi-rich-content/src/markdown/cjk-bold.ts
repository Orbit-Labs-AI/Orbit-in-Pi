import type { Token } from "./layout.ts";

// Translated labels such as **结论： **Passed have a trailing space that Markdown does not accept.
const CJK =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}\u3000-\u303f\uff00-\uffef\u2018\u2019\u201c\u201d\u2026\u2014\u00b7]/u;
const MAX_TEXT = 65_536;
const MAX_LABELS = 64;
const LABEL = /\*\*(?![\s*])([^\\`<>*\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]{1,512}?[:：][ \t]{1,3})\*\*(?!\*)/gu;
const UNSAFE_BEFORE = new Set(["\\", "*", "/", "=", "?", "&"]);

const literal = (token: Token, text: string): Token => ({ ...token, raw: text, text });

function isCandidate(token: Token): token is Token & { text: string } {
  if (token.type !== "text" || token.tokens?.length || token.escaped) return false;
  if (typeof token.text !== "string" || token.raw !== token.text || token.text.length > MAX_TEXT) return false;
  // Autolink labels are also text leaves. Do not hide literal URL characters.
  return token.text.includes("**") && !token.text.includes("://") && !/www\./i.test(token.text);
}

function boldLabels(token: Token): Token[] {
  if (!isCandidate(token)) return [token];
  const source = token.text,
    result: Token[] = [];
  let offset = 0,
    labels = 0;
  for (const match of source.matchAll(LABEL)) {
    const [raw, label] = match,
      at = match.index;
    if (!label || UNSAFE_BEFORE.has(source[at - 1] ?? "")) continue;
    const beside = [source[at - 1], [...label][0], label.trimEnd().at(-1), source[at + raw.length]];
    if (!beside.some((char) => char !== undefined && CJK.test(char))) continue;
    if (at > offset) result.push(literal(token, source.slice(offset, at)));
    result.push({ type: "strong", raw, text: label, tokens: [literal(token, label)] });
    offset = at + raw.length;
    if (++labels === MAX_LABELS) break;
  }
  if (!labels) return [token];
  if (offset < source.length) result.push(literal(token, source.slice(offset)));
  return result;
}

export function recoverLabelBold(tokens: Token[]): Token[] {
  return tokens.some((token) => token.type === "text" && token.text?.includes("**"))
    ? tokens.flatMap(boldLabels)
    : tokens;
}
