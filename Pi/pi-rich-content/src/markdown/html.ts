import { decodeHTML, decodeHTMLStrict } from "entities";
import { plainText } from "../kit/text.ts";
import type { Token } from "./layout.ts";
import { scriptGlyphs } from "./script-glyphs.ts";

/** Character references in Markdown text decode as CommonMark requires, but never to what a terminal obeys. */
export const decodeReferences = (text: string): string => plainText(decodeHTMLStrict(text));
/** The same with HTML's own rules, which also know references without a semicolon. */
const decoded = (text: string): string => plainText(decodeHTML(text));

/*
 * HTML in answers. Block HTML becomes Markdown that is drawn like any other; inline HTML is drawn with the Markdown
 * theme's styles. Only presentation changes: scripts never run, styles and event attributes are ignored, and unknown
 * tags disappear while their text stays.
 */
const COMMENT = "<!--[\\s\\S]*?(?:-->|$)";
const ATTRIBUTES = "(?:[^<>\"']|\"[^\"]*\"|'[^']*')*";
const TAG = `<(/?)([a-zA-Z][\\w-]*)(${ATTRIBUTES})>`;
const TAGS = new RegExp(TAG, "g");
const VOID = new Set(["br", "hr", "img", "input", "wbr", "meta", "link", "source", "col"]);
const DROP = ["script", "style", "template", "noscript", "iframe", "object", "svg", "math", "head", "title"];
const DROPPED = new RegExp(
  `${COMMENT}|<![a-z][^<>]*>|<(${DROP.join("|")})(?![\\w-])${ATTRIBUTES}>[\\s\\S]*?(?:</\\1\\s*>|$)`,
  "gi",
);
const BLOCK = new Set(
  (
    "p div section article header footer main nav aside center figure figcaption address dl dt dd body html details " +
    "summary h1 h2 h3 h4 h5 h6 hr pre blockquote ul ol li table caption thead tbody tfoot tr th td"
  ).split(" "),
);
/** What a new item, row or cell belongs to. All that is open in there ends before it. */
const PARENTS = new Map([
  ["li", ["ul", "ol"]],
  ["thead", ["table"]],
  ["tbody", ["table"]],
  ["tfoot", ["table"]],
  ["tr", ["table", "thead", "tbody", "tfoot"]],
  ["th", ["tr"]],
  ["td", ["tr"]],
]);
/** Tags further in than anybody writes are left out, their text is not. */
const MAX_DEPTH = 64;
/** One attribute: name, then an optional double-quoted, single-quoted or bare value. */
const ATTRIBUTE = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;

/** The decoded value of the first `name=…` attribute; names compare case-insensitively. */
export function attribute(attributes: string, name: string): string | undefined {
  const wanted = name.toLowerCase();
  for (const match of attributes.matchAll(ATTRIBUTE)) {
    const value = match[2] ?? match[3] ?? match[4];
    if (value !== undefined && match[1]?.toLowerCase() === wanted) return decoded(value);
  }
  return undefined;
}

/** `x²`-style text when every character has a Unicode form, else `^(x)` / `_(x)`. */
export function script(text: string, kind: "sup" | "sub"): string {
  const letters = scriptGlyphs(text, kind);
  if (letters) return letters;
  return kind === "sup" ? `^(${text})` : `_(${text})`;
}

interface Node<Leaf> {
  tag: string;
  attributes: string;
  children: (Leaf | Node<Leaf>)[];
  /** Whether it, or something in it, stands on lines of its own. */
  block: boolean;
}
const isNode = <Leaf extends object | string>(value: Leaf | Node<Leaf>): value is Node<Leaf> =>
  typeof value === "object" && "children" in value;

/** Nests what stands between tags. One that nothing closes ends with the tag around it. */
class Tree<Leaf extends object | string> {
  readonly root: Node<Leaf> = { tag: "", attributes: "", children: [], block: false };
  readonly #open = [this.root];

  add(leaf: Leaf): void {
    this.#open.at(-1)!.children.push(leaf);
  }

  /** Takes the parts `TAG` finds. */
  tag([source, closing, name, attributes]: readonly string[]): void {
    const tag = name!.toLowerCase();
    const open = this.#open;
    if (closing) {
      const at = open.findLastIndex((node) => node.tag === tag);
      if (at > 0) open.length = at;
      return;
    }
    const parents = PARENTS.get(tag);
    const parent = parents ? open.findLastIndex((node) => parents.includes(node.tag)) : -1;
    if (parent > 0) open.length = parent + 1;
    if (BLOCK.has(tag)) for (let at = open.length - 1; at >= 0 && !open[at]!.block; at--) open[at]!.block = true;
    const node = { tag, attributes: attributes!, children: [], block: BLOCK.has(tag) };
    open.at(-1)!.children.push(node);
    if (!VOID.has(tag) && !source!.endsWith("/>") && open.length < MAX_DEPTH) open.push(node);
  }
}

type Html = Node<string>;
/** A block of Markdown, and the same in one line for a title or a cell. */
interface Block {
  text: string;
  line: string;
  /** A list may follow the text of its item without an empty line. */
  tight?: boolean;
}

const pairs = <T>(names: readonly string[], value: T): [string, T][] => names.map((name): [string, T] => [name, value]);
/** Groups of synonymous tags. */
const BOLD = ["b", "strong"];
const ITALIC = ["i", "em", "cite", "var", "dfn"];
const UNDERLINE = ["u", "ins"];
const STRIKE = ["s", "del", "strike"];
const CODE = ["code", "kbd", "samp", "tt"];
/** Tags within a line that stay for the inline renderer. */
const KEPT = new Set([...BOLD, ...ITALIC, ...UNDERLINE, ...STRIKE, "mark", "q", "sub", "sup"]);

const FORMULA =
  /(\$\$[^$]+\$\$|\$(?!\s)[^$]*[^$\s]\$(?!\d)|\\\((?:[^\\]|\\[^()[\]])*\\\)|\\\[(?:[^\\]|\\[^()[\]])*\\\])/;
const SPECIAL = /&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);?|<|\\(?=[!-/:-@[-`{-~])/gi;
/** Signs that Markdown reads. The others stay as they are, for an address needs them. */
const MARKUP = /^[\\`*_[\]<>#~$|+-]$/;
/** What makes a reference of an ampersand before it. */
const REFERENCE = /^(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);/i;
const reference = (letter: string): string => `&#${letter.charCodeAt(0)};`;

/** The text between tags as Markdown. What it spells out, such as `&lt;b&gt;`, must not become markup. */
function literal(text: string): string {
  const escaped = (part: string): string =>
    part.replace(SPECIAL, (found, at: number) => {
      const letter = found.startsWith("&") ? decoded(found) : found;
      const read = letter === "&" ? REFERENCE.test(part.slice(at + found.length)) : MARKUP.test(letter);
      return read ? reference(letter) : letter;
    });
  return text
    .replace(/[ \t\n\r\f]+/g, " ")
    .split(FORMULA)
    .map((part, index) => (index % 2 ? decoded(part) : escaped(part)))
    .join("");
}

/** The code in a node, without the tags that color it. */
const codeIn = (node: string | Html): string => {
  if (typeof node === "string") return decoded(node);
  return node.tag === "br" ? "\n" : node.children.map(codeIn).join("");
};

/** Backquotes that the code between them does not have. */
const quotesFor = (code: string, least: number): string =>
  "`".repeat(Math.max(least, ...(code.match(/`+/g) ?? []).map((run) => run.length + 1)));

function codeSpan(code: string): string {
  if (!code.trim()) return code;
  // No cell of a Markdown table can have this in quotes.
  if (code.includes("\\|")) return `<code>${code.replace(/[!-/:-@[-`{-~]/g, reference)}</code>`;
  const quotes = quotesFor(code, 1);
  const blank = /^`|`$|^ .* $/.test(code) ? " " : "";
  return quotes + blank + code + blank + quotes;
}

function inlineOf(node: string | Html): string {
  if (typeof node === "string") return literal(node);
  const { attributes, tag } = node;
  if (tag === "br") return "\n";
  if (tag === "img") {
    const alt = (attribute(attributes, "alt") ?? "image").replace(/[`\\\s]+/g, " ").replace(/[[\]]/g, "\\$&");
    return `![${alt}](<${(attribute(attributes, "src") ?? "")
      .trim()
      .replace(/\s+/g, " ")
      .replace(/[\\<>]/g, "\\$&")}>)`;
  }
  if (CODE.includes(tag)) return codeSpan(codeIn(node).replace(/\s+/g, " "));
  const inner = node.children.map(inlineOf).join("");
  const href = tag === "a" ? attribute(attributes, "href") : undefined;
  if (href) return `<a href="${href.replace(/\s+/g, " ").replace(/&/g, "&amp;").replace(/"/g, "&quot;")}">${inner}</a>`;
  return KEPT.has(tag) ? `<${tag}>${inner}</${tag}>` : inner;
}

function blocksOf(nodes: Html["children"]): Block[] {
  const blocks: Block[] = [];
  let text = "";
  const end = (): void => {
    const lines = text.split("\n").map((line) => line.replace(/^ +| +$/g, ""));
    const seen = (line: string): boolean => /\S/.test(line.replace(/<[^>]*>/g, ""));
    const line = lines.slice(lines.findIndex(seen), lines.findLastIndex(seen) + 1).join("<br>");
    if (lines.some(seen)) blocks.push({ text: line, line });
    text = "";
  };
  for (const node of nodes) {
    if (typeof node === "string" || !node.block) text += inlineOf(node);
    else {
      end();
      blocks.push(...blockOf(node));
    }
  }
  end();
  return blocks;
}

const lineOf = ({ children }: Html): string =>
  blocksOf(children)
    .map(({ line }) => line)
    .join("<br>");
const several = (text: string): Block => ({ text, line: text.replaceAll("\n", "<br>") });

/** `class="language-ts"` or `lang-ts` → `ts`. */
const languageOf = ({ attributes }: Html): string | undefined => /(?:language|lang)-([\w+-]+)/.exec(attributes)?.[1];

function codeBlock(pre: Html): Block {
  const inner = pre.children.find((child): child is Html => typeof child !== "string" && child.tag === "code");
  const code = codeIn(pre)
    .replace(/^\n/, "")
    .replace(/\n[ \t]*$/, "");
  const quotes = quotesFor(code, 3);
  const language = languageOf(pre) ?? (inner && languageOf(inner)) ?? "";
  return { text: [quotes + language, code, quotes].join("\n"), line: code.split("\n").map(codeSpan).join("<br>") };
}

function listOf({ attributes, children, tag }: Html): Block[] {
  const given = attribute(attributes, "start") ?? "";
  const start = /^\d{1,9}$/.test(given) ? Number(given) : 1;
  let number = start;
  let loose = false;
  const items = children.flatMap((item) => {
    const blocks = blocksOf(typeof item === "string" || item.tag !== "li" ? [item] : item.children);
    if (!blocks.length && (typeof item === "string" || item.tag !== "li")) return [];
    const marker = tag === "ol" ? `${number++}. ` : "- ";
    const text = blocks.reduce((all, block, index) => {
      if (!index) return block.text;
      const close = block.tight && !blocks[index - 1]!.tight;
      loose ||= !close;
      return all + (close ? "\n" : "\n\n") + block.text;
    }, "");
    return [marker + text.replaceAll("\n", "\n" + " ".repeat(marker.length))];
  });
  // Another number than one can only begin a list after an empty line.
  return items.length ? [{ ...several(items.join(loose ? "\n\n" : "\n")), tight: tag === "ul" || start === 1 }] : [];
}

function tableOf(table: Html): Block[] {
  const above: Block[] = [];
  const rows: string[][] = [];
  // Markdown splits a row at every bar without a backslash of its own, so the two of a norm need their other name.
  const cellOf = (cell: Html): string =>
    lineOf(cell)
      .replace(/(?<!\\)((?:\\\\)*)\\\|/g, "$1\\Vert{}")
      .replace(/\|/g, "\\|");
  const read = (nodes: Html["children"]): void => {
    for (const node of nodes) {
      if (typeof node === "string") continue;
      const { children, tag } = node;
      if (tag === "caption") above.push(...blocksOf(children));
      else if (tag !== "tr") read(children);
      else rows.push(children.flatMap((cell) => (typeof cell === "string" ? [] : [cellOf(cell)])));
    }
  };
  read(table.children);
  const width = Math.max(0, ...rows.map((row) => row.length));
  if (!width) return above;
  const drawn = rows.map((row) => `| ${Array.from({ length: width }, (_, column) => row[column] ?? "").join(" | ")} |`);
  drawn.splice(1, 0, "|" + " --- |".repeat(width));
  return [...above, several(drawn.join("\n"))];
}

function blockOf(node: Html): Block[] {
  const { children, tag } = node;
  if (/^h[1-6]$/.test(tag)) {
    const line = lineOf(node);
    return line ? [{ text: "#".repeat(Number(tag[1])) + " " + line, line }] : [];
  }
  if (tag === "summary") {
    const line = `<b>▸ ${lineOf(node)}</b>`;
    return [{ text: line, line }];
  }
  if (tag === "hr") return [{ text: "---", line: "———" }];
  if (tag === "pre") return [codeBlock(node)];
  if (tag === "ul" || tag === "ol") return listOf(node);
  if (tag === "table") return tableOf(node);
  const blocks = blocksOf(children);
  if (tag !== "blockquote" || !blocks.length) return blocks;
  return [
    several(
      "> " +
        blocks
          .map(({ text }) => text)
          .join("\n\n")
          .replaceAll("\n", "\n> "),
    ),
  ];
}

/** Block HTML → Markdown. Text keeps its characters, and markup outside the subset disappears. */
export function htmlToMarkdown(html: string): string {
  const tree = new Tree<string>();
  const source = html.replace(DROPPED, "");
  let last = 0;
  for (const match of source.matchAll(TAGS)) {
    tree.add(source.slice(last, match.index));
    tree.tag(match);
    last = match.index + match[0].length;
  }
  tree.add(source.slice(last));
  return blocksOf(tree.root.children)
    .map(({ text }) => text)
    .join("\n\n");
}

interface InlineStyles {
  bold(text: string): string;
  italic(text: string): string;
  underline(text: string): string;
  strikethrough(text: string): string;
  code(text: string): string;
  link(text: string, href: string): string;
}

const ONE_TAG = new RegExp(`^${TAG}$`);

function parseInline(tokens: readonly Token[]): Node<Token> {
  const tree = new Tree<Token>();
  for (const token of tokens) {
    const raw = token.type === "html" ? token.raw.trim() : "";
    const tag = ONE_TAG.exec(raw);
    if (tag) tree.tag(tag);
    else if (!raw.startsWith("<!--")) tree.add(token);
  }
  return tree.root;
}

function spelled(children: Node<Token>["children"]): string | undefined {
  let text = "";
  for (const child of children) {
    if (isNode(child) || child.type !== "text" || child.formula) return undefined;
    text += child.text ?? "";
  }
  return text;
}

type Style = (inner: string, styles: InlineStyles, node: Node<Token>) => string;
const STYLES = new Map<string, Style>([
  ...pairs<Style>(BOLD, (inner, styles) => styles.bold(inner)),
  ...pairs<Style>(ITALIC, (inner, styles) => styles.italic(inner)),
  ...pairs<Style>(UNDERLINE, (inner, styles) => styles.underline(inner)),
  ...pairs<Style>(STRIKE, (inner, styles) => styles.strikethrough(inner)),
  ...pairs<Style>(CODE, (inner, styles) => styles.code(inner)),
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

function styleNode(node: Node<Token>, inner: string, styles: InlineStyles): string {
  const style = STYLES.get(node.tag);
  if (style) return style(inner, styles, node);
  return DROP.includes(node.tag) ? "" : inner;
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
  const draw = (node: Node<Token>): string => {
    const plain = node.tag === "sup" || node.tag === "sub" ? spelled(node.children) : undefined;
    if (plain !== undefined) return script(decoded(plain), node.tag as "sup" | "sub");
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
