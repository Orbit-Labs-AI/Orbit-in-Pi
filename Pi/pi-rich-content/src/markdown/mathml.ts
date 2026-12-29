import xmldom, { type Document, type Element, type Node } from "@xmldom/xmldom";
import katex from "katex";
import { MathLayout, URL_TEXT, fail, type Box, type TextMathLayout } from "./math-layout.ts";

const MATHML = "http://www.w3.org/1998/Math/MathML";
const MAX_MARKUP = 65_536;
const MAX_NODES = 1024;
const MAX_DEPTH = 48;
const SOURCE_UNSAFE = /[\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/u;
// KaTeX can omit style, tags and dimensions from MathML. Reject them before parsing rather than show a different formula.
const LOST =
  /^(?:math(?:bb|bf|bfit|cal|frak|it|normal|rm|scr|sf|sfit|tt)|text(?:bf|it|md|normal|rm|sc|sf|sl|tt|up)|bm|boldsymbol|boldmath|unboldmath|rm|bf|it|sf|tt|cal|frak|em|emph|tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge|tag|notag|nonumber|label|ref|eqref|arraystretch|arraycolsep|hspace|hskip|kern|mkern|mskip|href|url|includegraphics|html.*|class|style|cssId|char|unicode|csname|endcsname|message|errmessage|show|typeout)$/u;
const MACROS =
  /^(?:[gex]?def|newcommand|renewcommand|providecommand|let|futurelet|expandafter|noexpand|TextOrMath|cr|newline)$/u;
const VARIANT_GREEK = /^var(?:Gamma|Delta|Theta|Lambda|Xi|Pi|Sigma|Upsilon|Phi|Psi|Omega)$/u;
/** An intentionally conservative total bound also limits unbraced
 * command nesting, which a brace-only screen cannot see. */
const STRUCTURAL =
  /^(?:[dtc]?frac|sqrt|root|left|begin|bgroup|begingroup|def|gdef|edef|xdef|newcommand|renewcommand)$/u;

class SourceBudget {
  braces = 0;
  #commands = 0;
  #structural = 0;
  #chain = 0;

  command(source: string, index: number): number | undefined {
    const command = /^[a-zA-Z@]+/u.exec(source.slice(index + 1))?.[0];
    if (++this.#commands > 128 || ++this.#chain > 24) return undefined;
    if (!command) return 1; // Escaped braces/percent and \\ are not grouping tokens.
    if (LOST.test(command) || command.includes("@") || MACROS.test(command) || VARIANT_GREEK.test(command))
      return undefined;
    if (STRUCTURAL.test(command) && ++this.#structural > 32) return undefined;
    return command.length;
  }

  character(char: string): boolean {
    if (char === "{") return ++this.braces <= 24;
    if (char === "}") {
      if (--this.braces < 0) return false;
      this.#chain = 0;
      return true;
    }
    if (char === "%") return false; // No comment-dependent preflight interpretation.
    if (!/\s/u.test(char)) this.#chain = 0;
    return true;
  }
}

/** This is a resource/metadata screen, NOT a TeX parser. KaTeX owns parsing. */
function preflight(source: string): boolean {
  if (!source.trim() || SOURCE_UNSAFE.test(source) || URL_TEXT.test(source)) return false;
  if (/\\\\\s*\[/u.test(source)) return false;
  const budget = new SourceBudget();
  for (let i = 0; i < source.length; i++) {
    if (source[i] !== "\\") {
      if (!budget.character(source.charAt(i))) return false;
      continue;
    }
    const span = budget.command(source, i);
    if (span === undefined) return false;
    i += span;
  }
  return budget.braces === 0;
}

function attrs(node: Element, allowed: Record<string, string | RegExp> = {}): void {
  for (let i = 0; i < node.attributes.length; i++) {
    const attr = node.attributes.item(i);
    if (!attr || !Object.hasOwn(allowed, attr.name)) fail();
    const rule = allowed[attr.name];
    if (typeof rule === "string" ? attr.value !== rule : !rule?.test(attr.value)) fail();
  }
}

function children(node: Element): Element[] {
  const result: Element[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 1) result.push(child as Element);
    else if (child.nodeType !== 3 || child.nodeValue?.trim()) fail();
  }
  return result;
}

function text(node: Element): string {
  let result = "";
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.nodeType !== 3) fail();
    result += child.nodeValue ?? "";
  }
  return result;
}

function parseMarkup(markup: string): Document {
  if (markup.length > MAX_MARKUP || /<!|<\?/u.test(markup)) fail();
  // Throw even on warnings: xmldom must neither repair a partial tree nor log.
  const document = new xmldom.DOMParser({ onError: fail }).parseFromString(markup, "application/xml");
  let count = 0;
  const visit = (node: Node, depth: number): void => {
    if (++count > MAX_NODES || depth > MAX_DEPTH) fail();
    if (node.nodeType !== 1 && node.nodeType !== 3 && node.nodeType !== 9) fail();
    for (let child = node.firstChild; child; child = child.nextSibling) visit(child, depth + 1);
  };
  visit(document, 0);
  return document;
}

function katexWrapped(span: Element): Element {
  if (span.namespaceURI && span.namespaceURI !== "http://www.w3.org/1999/xhtml") fail();
  attrs(span, { class: "katex" });
  if (span.getAttribute("class") !== "katex") fail();
  const nested = children(span);
  if (nested.length !== 1) fail();
  return nested[0] ?? fail();
}

function mathRoot(document: Document): Element {
  let root = document.documentElement;
  if (!root) fail();
  for (let child = document.firstChild; child; child = child.nextSibling) {
    if (child !== root && (child.nodeType !== 3 || child.nodeValue?.trim())) fail();
  }
  // A bare <math> or the public, unstyled KaTeX wrapper is sufficient. No
  // version sniffing, HTML rendering, or undocumented parse/AST APIs are used.
  if (root.tagName === "span") root = katexWrapped(root);
  if (root.tagName !== "math" || root.namespaceURI !== MATHML) fail();
  return root;
}

function semanticsBody(root: Element, source: string): Element {
  attrs(root, { xmlns: MATHML, display: "block" });
  if (root.getAttribute("display") !== "block") fail();
  const [semantics, extra] = children(root);
  if (!semantics || extra || semantics.tagName !== "semantics") fail();
  attrs(semantics);
  const [body, annotation, trailing] = children(semantics);
  if (!body || !annotation || trailing || annotation.tagName !== "annotation") fail();
  attrs(annotation, { encoding: "application/x-tex" });
  if (
    annotation.getAttribute("encoding") !== "application/x-tex" ||
    text(annotation) !== source.replace(/\r\n?/gu, "\n")
  )
    fail();
  return body;
}

function assertMathNamespace(node: Element): void {
  if (node.namespaceURI !== MATHML || node.prefix) fail();
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 1) assertMathNamespace(child as Element);
  }
}

function expression(markup: string, source: string): Element {
  const root = mathRoot(parseMarkup(markup));
  const body = semanticsBody(root, source);
  assertMathNamespace(root);
  return body;
}

const TOKENS = new Set(["mi", "mn", "mo", "mtext"]);
const OPERATOR_ATTRS = {
  mathvariant: "normal",
  fence: /^(?:true|false)$/u,
  stretchy: /^(?:true|false)$/u,
  separator: /^(?:true|false)$/u,
  lspace: "0em",
  rspace: "0em",
} satisfies Record<string, string | RegExp>;
const ELEMENT_ATTRS = new Map<string, Record<string, string | RegExp>>([
  ["mstyle", { scriptlevel: "0", displaystyle: /^(?:true|false)$/u }],
  ["mfrac", { linethickness: "0px" }],
  ["munder", { accent: "false", accentunder: "false" }],
  ["mover", { accent: "false", accentunder: "false" }],
  ["munderover", { accent: "false", accentunder: "false" }],
]);
function attributeList(node: Element, name: string, fallback: string, count: number): string[] {
  const values = (node.getAttribute(name) || fallback).split(" ");
  if (values.length !== 1 && values.length !== Math.max(1, count)) fail();
  return Array.from({ length: count }, (_, i) => values[i] ?? values[0]!);
}

type Operands = { 1: [Box]; 2: [Box, Box]; 3: [Box, Box, Box] };

class MathMLLayout extends MathLayout {
  private token(node: Element): Box {
    attrs(node, node.tagName === "mo" ? OPERATOR_ATTRS : { mathvariant: "normal" });
    const raw = text(node);
    if (node.tagName === "mo" && raw === "\u2061") {
      return this.literal(" ", { left: "space", right: "space", limits: true, application: true }); // Function application, not a terminal format code.
    }
    if (!raw) fail();
    // Uppercase Greek defaults to italic in <mi>, while ordinary TeX \Gamma
    // is explicitly upright. Do not collapse italic aliases to the same glyph.
    if (node.tagName === "mi" && /^[ΓΔΘΛΞΠΣΥΦΨΩ]$/u.test(raw) && !node.hasAttribute("mathvariant")) fail();
    // Positive TeX text spaces are quantized to terminal cells. Negative spaces
    // (KaTeX's U+2063 marker) and combining overlays are deliberately rejected.
    const value = raw.replace(/[\u00a0\u2000-\u200a\u202f\u205f]/gu, " ");
    const fence =
      node.getAttribute("fence") === "true" && node.getAttribute("stretchy") !== "false" ? value : undefined;
    if (node.getAttribute("stretchy") === "true" && !fence) fail();
    return this.symbol(node.tagName, value, fence);
  }
  private em(value: string): number {
    if (!/^(?:\d+(?:\.\d+)?|\.\d+)em$/u.test(value)) fail();
    const em = Number.parseFloat(value);
    if (em > 4) fail();
    return em;
  }

  private tableRow(row: Element): Box[] {
    if (row.tagName !== "mtr") fail();
    attrs(row);
    return children(row).map((cell) => {
      if (cell.tagName !== "mtd") fail();
      attrs(cell);
      return this.row(children(cell).map((child) => this.render(child)));
    });
  }

  private tableCells(node: Element): Box[][] {
    attrs(node, {
      columnalign: /^(?:left|center|right)(?: (?:left|center|right))*$/u,
      columnspacing: /^[\d.em ]+$/u,
      rowspacing: /^[\d.em ]+$/u,
    });
    const rows = children(node);
    if (!rows.length || rows.length > 16) fail();
    const cells = rows.map((row) => this.tableRow(row));
    const columns = cells[0]?.length ?? 0;
    if (!columns || columns > 16 || cells.some((row) => row.length !== columns)) fail();
    return cells;
  }

  private table(node: Element): Box {
    const cells = this.tableCells(node);
    const columns = cells[0]?.length ?? 0;
    const aligns = attributeList(node, "columnalign", "center", columns);
    const gaps = attributeList(node, "columnspacing", "1em", columns - 1).map((value) => Math.ceil(this.em(value) * 2));
    const rowGaps = attributeList(node, "rowspacing", "0.16em", cells.length - 1).map((value) =>
      Math.ceil(this.em(value)),
    );
    return this.tableBox(cells, { aligns, gaps, rowGaps });
  }

  private space(node: Element): Box {
    attrs(node, { width: /^[\d.]+em$/u });
    const width = node.getAttribute("width");
    // KaTeX emits an empty mspace for an ignored display-mode \\ even with
    // strict:'error'. Dropping it would merge separate values (1\\2 → 12).
    if (!width || children(node).length) fail();
    return this.literal(" ".repeat(Math.ceil(this.em(width) * 2)), { left: "space", right: "space" });
  }

  render(node: Element): Box {
    const name = node.tagName;
    if (TOKENS.has(name)) return this.token(node);
    if (name === "mtable") return this.table(node);
    if (name === "mspace") return this.space(node);
    attrs(node, ELEMENT_ATTRS.get(name) ?? {});
    const nodes = children(node);
    if (name === "mrow" || name === "mstyle") return this.row(nodes.map((child) => this.render(child)));
    const operands = <N extends keyof Operands>(count: N): Operands[N] => {
      if (nodes.length !== count) fail();
      return nodes.map((child) => this.render(child)) as Operands[N];
    };
    switch (name) {
      case "mfrac":
        return this.fraction(...operands(2), !node.hasAttribute("linethickness"));
      case "msqrt":
        return this.radical(...operands(1));
      case "mroot":
        return this.radical(...operands(2));
      case "msub":
        return this.script(...operands(2));
      case "msup": {
        const [base, upper] = operands(2);
        return this.script(base, undefined, upper);
      }
      case "msubsup":
        return this.script(...operands(3));
      case "munder":
        return this.limits(...operands(2));
      case "mover": {
        const [base, upper] = operands(2);
        return this.limits(base, undefined, upper);
      }
      case "munderover":
        return this.limits(...operands(3));
      default:
        return fail();
    }
  }
}

export function layOut(source: string, visibleWidth: (text: string) => number): TextMathLayout | undefined {
  try {
    if (!preflight(source)) fail();
    const markup = katex.renderToString(source, {
      output: "mathml",
      displayMode: true,
      trust: false,
      throwOnError: true,
      strict: "error",
      macros: Object.create(null),
      maxExpand: 256,
      maxSize: 4,
    });
    const box = new MathMLLayout(visibleWidth).render(expression(markup, source));
    if (box.width && box.lines.some((line) => line.trim()))
      return { lines: box.lines, width: box.width, baseline: box.baseline };
  } catch {
    /* Invalid, unsupported or over-budget: the caller selects its safe fallback. */
  }
  return undefined;
}
