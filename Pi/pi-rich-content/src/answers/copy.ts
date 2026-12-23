import { Marked, type Token, type Tokens, type TokenizerExtension } from "marked";

/** Something `/rich copy` can put on the clipboard, without frames or terminal styling. */
export interface CopyTarget {
  /** Picker label, for example `Code 2 · ts · const x = 1;`. */
  label: string;
  text: string;
}

const MAX_SOURCE = 512_000;
const DISPLAY_MATH = /^ {0,3}(?:\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\])[ \t]*(?:\n|$)/;
const DISPLAY_START = /(?:^|\n) {0,3}(?:\$\$|\\\[)/;

interface DisplayMath {
  type: "displayMath";
  raw: string;
  text: string;
}

/** Block `$$…$$` and `\[…\]`, as Pi's renderer recognizes them; code blocks are lexed before this runs. */
const displayMath: TokenizerExtension = {
  name: "displayMath",
  level: "block",
  start(source) {
    const match = DISPLAY_START.exec(source);
    if (!match) return undefined;
    return match[0].startsWith("\n") ? match.index + 1 : match.index;
  },
  tokenizer(source): DisplayMath | undefined {
    const match = DISPLAY_MATH.exec(source);
    const text = (match?.[1] ?? match?.[2])?.trim();
    return match && text ? { type: "displayMath", raw: match[0], text } : undefined;
  },
};

function preview(text: string, width = 48): string {
  const line =
    text
      .split("\n")
      .find((item) => item.trim())
      ?.trim() ?? "";
  return line.length > width ? `${line.slice(0, width - 1)}…` : line;
}

const isCode = (token: Token): token is Tokens.Code => token.type === "code" && typeof token.text === "string";
const isTable = (token: Token): token is Tokens.Table =>
  token.type === "table" && "header" in token && Array.isArray(token.header);
const isMath = (token: Token): token is Token & DisplayMath =>
  token.type === "displayMath" && typeof token.text === "string";

function walk(tokens: readonly Token[], visit: (token: Token) => void) {
  for (const token of tokens) {
    visit(token);
    if (token.type === "list") for (const item of token.items) walk(item.tokens, visit);
    else if ("tokens" in token && Array.isArray(token.tokens) && token.type !== "table") walk(token.tokens, visit);
  }
}

/** The whole answer, then its code blocks, tables and display formulas in document order, each kind numbered on its own. */
export function copyTargets(source: string): CopyTarget[] {
  if (!source.trim() || source.length > MAX_SOURCE) return [];
  const targets: CopyTarget[] = [{ label: "Whole answer · Markdown", text: source }];
  const count = { code: 0, table: 0, math: 0 };
  const parser = new Marked({ gfm: true });
  parser.use({ extensions: [displayMath] });
  walk(parser.lexer(source), (token) => {
    if (isMath(token) || (isCode(token) && token.lang?.trim().toLowerCase() === "math")) {
      targets.push({ label: `Math ${++count.math} · ${preview(token.text)}`, text: token.text.trim() });
    } else if (isCode(token)) {
      const language = token.lang?.split(/\s+/)[0];
      targets.push({
        label: `Code ${++count.code}${language ? ` · ${language}` : ""} · ${preview(token.text)}`,
        text: token.text,
      });
    } else if (isTable(token)) {
      const header = token.header.map((cell: Tokens.TableCell) => cell.text).join(" | ");
      targets.push({ label: `Table ${++count.table} · ${preview(header)}`, text: token.raw.trim() });
    }
  });
  return targets;
}

/** `all`, `last` (the last code block) or a 1-based item number; undefined means "ask". */
export function pickTarget(targets: readonly CopyTarget[], selector: string): CopyTarget | undefined {
  const value = selector.trim().toLowerCase();
  if (!value) return undefined;
  if (value === "all") return targets[0];
  if (value === "last") return targets.findLast((target) => target.label.startsWith("Code "));
  const index = /^\d{1,3}$/.test(value) ? Number(value) : Number.NaN;
  return Number.isInteger(index) && index >= 1 ? targets[index] : undefined;
}
