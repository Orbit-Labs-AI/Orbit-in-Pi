import { decodeHTML, decodeHTMLStrict } from "entities";
import type { Token } from "./layout.ts";
import { scriptGlyphs } from "./script-glyphs.ts";

const REPLACEMENT_CHARACTER = String.fromCodePoint(0xfffd);
const CONTROL_CHARACTERS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;

/** Character references in Markdown text decode as CommonMark requires; a decoded control character never reaches the terminal. */
export function decodeReferences(text: string): string {
  return decodeHTMLStrict(text).replace(CONTROL_CHARACTERS, REPLACEMENT_CHARACTER);
}

/**
 * HTML's own entity decoding, with the same guard: `&#27;]52;…&#7;` in an answer must not become an escape sequence
 * that writes the clipboard, hides text or breaks out of a hyperlink on every redraw. Tab and newline stay.
 */
function decodeSafe(text: string): string {
  return decodeHTML(text).replace(CONTROL_CHARACTERS, REPLACEMENT_CHARACTER);
}

/*
 * HTML in answers. Block HTML becomes Markdown that the patched renderer draws
 * like any other answer; inline HTML is drawn with the Markdown theme's styles.
 * Only presentation changes: scripts never run, styles and event attributes are
 * ignored, and unknown tags disappear while their text stays.
 */
const TAG = /<!--[\s\S]*?(?:-->|$)|<\/?([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)\/?>/g;
const VOID = new Set(["br", "hr", "img", "input", "wbr", "meta", "link", "source", "col"]);
const DROP = new Set(["script", "style", "template", "noscript", "iframe", "object", "svg", "math", "head", "title"]);
const BLOCK = new Set([
  "p",
  "div",
  "section",
  "article",
  "header",
  "footer",
  "main",
  "nav",
  "aside",
  "center",
  "figure",
  "figcaption",
  "address",
  "dl",
  "dt",
  "dd",
  "body",
  "html",
]);
/** One attribute: name, then an optional double-quoted, single-quoted or bare value. */
const ATTRIBUTE = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;

/** The decoded value of the first `name=…` attribute; names compare case-insensitively. */
export function attribute(attributes: string, name: string): string | undefined {
  const wanted = name.toLowerCase();
  for (const match of attributes.matchAll(ATTRIBUTE)) {
    const value = match[2] ?? match[3] ?? match[4];
    if (value !== undefined && match[1]?.toLowerCase() === wanted) return decodeSafe(value);
  }
  return undefined;
}

/** `x²`-style text when every character has a Unicode form, else `^(x)` / `_(x)`. */
export function script(text: string, kind: "sup" | "sub"): string {
  const letters = scriptGlyphs(text, kind);
  if (letters) return letters;
  return kind === "sup" ? `^(${text})` : `_(${text})`;
}

const escapeCell = (text: string) => text.replace(/[\\|]/g, "\\$&").replace(/\s+/g, " ").trim();
/** `class="language-ts"` or `lang-ts` → `ts`. */
const language = (attributes: string) => /(?:language|lang)-([\w+-]+)/.exec(attributes)?.[1] ?? "";

interface Converter {
  out: string;
  links: string[];
  lists: { ordered: boolean; index: number }[];
  pre: number;
  drop: number;
  quote: number;
  table?: { rows: string[][]; head: boolean };
  cell?: string;
}

function write(state: Converter, text: string) {
  if (state.drop) return;
  if (state.table && state.cell !== undefined) state.cell += text;
  else if (state.table) return;
  else state.out += text;
}

/** The text without the blanks at its end; a regular expression for them reads the whole text at every tag. */
function withoutBlankEnd(text: string): string {
  let end = text.length;
  while (end > 0 && (text[end - 1] === " " || text[end - 1] === "\t")) end--;
  return text.slice(0, end);
}

function newline(state: Converter, blank = false) {
  if (state.table) return;
  const prefix = "> ".repeat(state.quote);
  if (!/\S/.test(state.out)) {
    state.out = prefix;
    return;
  }
  state.out = withoutBlankEnd(state.out);
  if (!state.out.endsWith("\n")) state.out += "\n";
  if (blank && !state.out.endsWith("\n\n")) state.out += prefix.trimEnd() + "\n";
  state.out += prefix;
}

function flushTable(state: Converter) {
  const table = state.table;
  state.table = undefined;
  if (!table?.rows.length) return;
  const width = Math.max(...table.rows.map((row) => row.length));
  const pad = (row: string[]) =>
    `| ${[...row, ...new Array<string>(width - row.length).fill("")].map(escapeCell).join(" | ")} |`;
  newline(state, true);
  const [head = [], ...body] = table.rows;
  state.out += [pad(head), `| ${new Array<string>(width).fill("---").join(" | ")} |`, ...body.map(pad)].join("\n");
  newline(state, true);
}

/** Groups of synonymous tags. */
const BOLD = ["b", "strong"];
const ITALIC = ["i", "em", "cite", "var", "dfn"];
const STRIKE = ["s", "del", "strike"];
const CODE = new Set(["code", "kbd", "samp", "tt"]);
const HEADING = /^h[1-6]$/;

const pairs = <T>(names: readonly string[], value: T): [string, T][] => names.map((name): [string, T] => [name, value]);

/** Inline tags that become a pair of Markdown markers. */
const MARKERS = new Map<string, readonly [string, string]>([
  ...pairs(BOLD, ["**", "**"] as const),
  ...pairs(ITALIC, ["*", "*"] as const),
  ...pairs(STRIKE, ["~~", "~~"] as const),
  ["q", ["“", "”"]],
]);

function lineBreak(state: Converter) {
  if (state.table && state.cell !== undefined) state.cell += " ";
  else write(state, "  \n" + "> ".repeat(state.quote));
}

function openCode(state: Converter, attributes: string) {
  if (!state.pre) write(state, "`");
  // <pre><code class="language-x">: the fence takes the language.
  else if (state.out.endsWith("```\n")) state.out = state.out.slice(0, -1) + language(attributes) + "\n";
}

function openList(state: Converter, attributes: string, tag: string) {
  state.lists.push({ ordered: tag === "ol", index: Number(attribute(attributes, "start") ?? 1) || 1 });
  newline(state);
}

function openItem(state: Converter) {
  const list = state.lists.at(-1) ?? { ordered: false, index: 1 };
  newline(state);
  write(state, "  ".repeat(Math.max(0, state.lists.length - 1)) + (list.ordered ? `${list.index++}. ` : "- "));
}

type OpenHandler = (state: Converter, attributes: string, tag: string) => void;
const OPEN = new Map<string, OpenHandler>([
  ["br", lineBreak],
  [
    "hr",
    (state) => {
      newline(state, true);
      write(state, "---");
      newline(state, true);
    },
  ],
  [
    "img",
    (state, attributes) =>
      write(state, `![${attribute(attributes, "alt") ?? "image"}](${attribute(attributes, "src") ?? ""})`),
  ],
  [
    "a",
    (state, attributes) => {
      state.links.push(attribute(attributes, "href") ?? "");
      write(state, "[");
    },
  ],
  [
    "summary",
    (state) => {
      newline(state, true);
      write(state, "**▸ ");
    },
  ],
  [
    "blockquote",
    (state) => {
      state.quote++;
      newline(state, true);
    },
  ],
  [
    "pre",
    (state, attributes) => {
      state.pre++;
      newline(state, true);
      write(state, "```" + language(attributes) + "\n");
    },
  ],
  ...pairs<OpenHandler>(["ul", "ol"], openList),
  ["li", openItem],
  [
    "table",
    (state) => {
      state.table = { rows: [], head: false };
    },
  ],
  [
    "tr",
    (state) => {
      state.table?.rows.push([]);
    },
  ],
  ...pairs<OpenHandler>(["th", "td"], (state) => {
    if (state.table) state.cell = "";
  }),
]);

const CLOSE = new Map<string, (state: Converter) => void>([
  ["a", (state) => write(state, `](${state.links.pop() ?? ""})`)],
  [
    "summary",
    (state) => {
      write(state, "**");
      newline(state, true);
    },
  ],
  [
    "blockquote",
    (state) => {
      state.quote = Math.max(0, state.quote - 1);
      newline(state, true);
    },
  ],
  [
    "pre",
    (state) => {
      state.pre = Math.max(0, state.pre - 1);
      state.out = state.out.replace(/\n?$/, "\n");
      write(state, "```");
      newline(state, true);
    },
  ],
  ...pairs(["ul", "ol"], (state: Converter) => {
    state.lists.pop();
    newline(state, true);
  }),
  ...pairs(["th", "td"], (state: Converter) => {
    state.table?.rows.at(-1)?.push(state.cell ?? "");
    state.cell = undefined;
  }),
  ["table", flushTable],
]);

const isBlock = (tag: string) => BLOCK.has(tag) || tag === "details";

function openTag(state: Converter, tag: string, attributes: string) {
  if (DROP.has(tag)) {
    state.drop++;
    return;
  }
  if (state.drop) return;
  const marker = MARKERS.get(tag);
  if (marker) write(state, marker[0]);
  else if (CODE.has(tag)) openCode(state, attributes);
  else if (OPEN.has(tag)) OPEN.get(tag)?.(state, attributes, tag);
  else if (HEADING.test(tag)) {
    newline(state, true);
    write(state, "#".repeat(Number(tag[1])) + " ");
  } else if (isBlock(tag)) newline(state, true);
}

function closeTag(state: Converter, tag: string) {
  if (DROP.has(tag)) {
    state.drop = Math.max(0, state.drop - 1);
    return;
  }
  if (state.drop) return;
  const marker = MARKERS.get(tag);
  if (marker) write(state, marker[1]);
  else if (CODE.has(tag)) {
    if (!state.pre) write(state, "`");
  } else if (CLOSE.has(tag)) CLOSE.get(tag)?.(state);
  else if (HEADING.test(tag) || isBlock(tag)) newline(state, true);
}

/** Block HTML → Markdown. Text keeps its characters; entities are decoded; markup outside the subset disappears. */
export function htmlToMarkdown(html: string): string {
  const state: Converter = { out: "", links: [], lists: [], pre: 0, drop: 0, quote: 0 };
  let last = 0;
  const text = (raw: string) => {
    const decoded = decodeSafe(raw);
    write(state, state.pre ? decoded : decoded.replace(/\s+/g, " "));
  };
  for (const match of html.matchAll(TAG)) {
    text(html.slice(last, match.index));
    last = match.index + match[0].length;
    const tag = match[1]?.toLowerCase();
    if (!tag) continue; // Comment.
    if (match[0].startsWith("</")) closeTag(state, tag);
    else {
      openTag(state, tag, match[2] ?? "");
      if (match[0].endsWith("/>") && !VOID.has(tag)) closeTag(state, tag);
    }
  }
  text(html.slice(last));
  if (state.table) flushTable(state);
  return state.out
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

interface InlineStyles {
  bold(text: string): string;
  italic(text: string): string;
  underline(text: string): string;
  strikethrough(text: string): string;
  code(text: string): string;
  link(text: string, href: string): string;
}

interface Node {
  tag: string;
  attributes: string;
  children: (Token | Node)[];
}
const isNode = (value: Token | Node): value is Node => "children" in value;

function parseInline(tokens: readonly Token[]): Node {
  const root: Node = { tag: "", attributes: "", children: [] };
  const stack = [root];
  for (const token of tokens) {
    const match =
      token.type === "html" ? /^<(\/?)([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)\/?>$/.exec(token.raw.trim()) : null;
    if (token.type === "html" && token.raw.trimStart().startsWith("<!--")) continue;
    if (!match?.[2]) {
      stack.at(-1)?.children.push(token);
      continue;
    }
    const tag = match[2].toLowerCase();
    if (match[1]) {
      const index = stack.findLastIndex((node) => node.tag === tag);
      if (index > 0) stack.length = index;
      continue;
    }
    const node: Node = { tag, attributes: match[3] ?? "", children: [] };
    stack.at(-1)?.children.push(node);
    if (!VOID.has(tag) && !token.raw.trim().endsWith("/>")) stack.push(node);
  }
  return root;
}

function plainText(children: readonly (Token | Node)[]): string | undefined {
  let text = "";
  for (const child of children) {
    if (isNode(child) || child.type !== "text" || child.formula) return undefined;
    text += child.text ?? "";
  }
  return text;
}

type Style = (inner: string, styles: InlineStyles, node: Node) => string;
const STYLES = new Map<string, Style>([
  ...pairs<Style>(BOLD, (inner, styles) => styles.bold(inner)),
  ...pairs<Style>(ITALIC, (inner, styles) => styles.italic(inner)),
  ...pairs<Style>(["u", "ins"], (inner, styles) => styles.underline(inner)),
  ...pairs<Style>(STRIKE, (inner, styles) => styles.strikethrough(inner)),
  ...pairs<Style>([...CODE], (inner, styles) => styles.code(inner)),
  ["mark", (inner) => `\x1b[7m${inner}\x1b[27m`],
  ["q", (inner) => `“${inner}”`],
  [
    "a",
    (inner, styles, node) => {
      const href = attribute(node.attributes, "href");
      return href ? styles.link(inner, href) : inner;
    },
  ],
  ["br", () => "\n"],
  ["hr", () => "———"],
  ["img", (_inner, _styles, node) => `▧ ${attribute(node.attributes, "alt") ?? "image"}`],
]);

function styleNode(node: Node, inner: string, styles: InlineStyles): string {
  const style = STYLES.get(node.tag);
  if (style) return style(inner, styles, node);
  return DROP.has(node.tag) ? "" : inner;
}

/**
 * Inline tokens with HTML tags → styled text. Runs of ordinary tokens go
 * through `render` (the native inline renderer), tags become styles.
 */
export function renderInlineHtml(
  tokens: readonly Token[],
  render: (tokens: Token[]) => string,
  styles: InlineStyles,
): string {
  const draw = (node: Node): string => {
    const plain = node.tag === "sup" || node.tag === "sub" ? plainText(node.children) : undefined;
    if (plain !== undefined) return script(decodeSafe(plain), node.tag as "sup" | "sub");
    let inner = "";
    let run: Token[] = [];
    const flush = () => {
      if (run.length) inner += render(run);
      run = [];
    };
    for (const child of node.children) {
      if (isNode(child)) {
        flush();
        inner += draw(child);
      } else run.push(child);
    }
    flush();
    return node.tag ? styleNode(node, inner, styles) : inner;
  };
  return draw(parseInline(tokens));
}
