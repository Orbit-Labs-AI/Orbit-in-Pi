import { recoverLabelBold } from "./cjk-bold.ts";
import type { FormulaRenderer } from "./formula-renderer.ts";
import { decodeReferences, renderInlineHtml } from "./html.ts";
import type { Token } from "./layout.ts";
import { codePath, linkTarget, type LinkResolver, type LinkTarget } from "./links.ts";
import type { Frame, NativeMarkdown, RenderHost } from "./render-frame.ts";

/** Code inside a link belongs to that link: it never opens a file of its own. */
function insideLink(tokens: Token[]): Token[] {
  return tokens.map((token) => {
    if (token.type === "codespan") return { ...token, linked: true };
    return token.tokens ? { ...token, tokens: insideLink(token.tokens) } : token;
  });
}

/** What closes a clause stands behind the formula before it, never at the start of a line. */
const CLOSING = /^[,.;:!?，。；：、！？)）\]】」』》]+/u;

/** Gives formulas that need several rows lines of their own, between the lines of the text around them. */
function setApart(tokens: Token[], frame: Frame, nested: boolean, measure: (text: string) => number): Token[] {
  const { inlineWidth: width, inlineFlush: flush, inlineLed: led } = frame;
  const out: Token[] = [];
  const line = (text: string): Token => ({ type: "text", raw: text, text });
  /** What the text ends with: the start of a line, text, or a picture. */
  let end: "line" | "text" | "picture" = nested || led ? "text" : "line";
  for (const [index, token] of tokens.entries()) {
    if (token.picture) {
      const { columns, lines } = token.picture;
      const following = tokens[index + 1];
      const indent = " ".repeat(flush ? 0 : Math.floor((width - columns) / 2));
      const found = CLOSING.exec((following?.type === "text" && following.text) || "")?.[0] ?? "";
      const closing = indent.length + columns + measure(found) <= width ? found : "";
      if (closing) tokens[index + 1] = { ...following!, text: following!.text!.slice(closing.length) };
      // The other rows leave the same room. Else a column aligned to the right or the middle would shift them.
      const blank = " ".repeat(measure(closing));
      const rows = lines.map((row, at) => indent + row + (at === lines.length >> 1 ? closing : blank));
      out.push({ ...line((end === "line" ? "" : "\n") + rows.join("\n")), formula: true });
      end = "picture";
      continue;
    }
    const text = token.type === "text" && !token.tokens?.length ? (token.text ?? "") : undefined;
    if (end !== "picture") out.push(token);
    else if (token.type === "br") out.push(token);
    else if (text === undefined) out.push(line("\n"), token);
    else if (text.trim()) out.push({ ...token, text: "\n" + text.trimStart() });
    else continue;
    end = token.type === "br" || /\n\s*$/u.test(text ?? "") ? "line" : "text";
  }
  return nested && end === "picture" ? [...out, line("\n")] : out;
}

/** The cells of a picture have their own color; what surrounds the text, such as a quote, has to begin again after it. */
function resuming(token: Token, style: unknown): Token {
  const prefix = (style as { stylePrefix?: unknown } | undefined)?.stylePrefix;
  if (typeof prefix !== "string" || !prefix) return token;
  const { picture, text } = token;
  return picture
    ? { ...token, picture: { ...picture, lines: picture.lines.map((line) => line + prefix) } }
    : { ...token, text: text + prefix };
}

export class InlineRenderer {
  readonly #host: RenderHost;
  readonly #formulas: FormulaRenderer;
  /** How deep the text is within bold, links and the like, whose neighbors it does not see. */
  #depth = 0;

  constructor(host: RenderHost, formulas: FormulaRenderer) {
    this.#host = host;
    this.#formulas = formulas;
  }

  /** Pi's own resolver from the component's theme; components with a plain theme (cards, the input) use the session's. */
  #resolver(component: NativeMarkdown): LinkResolver | undefined {
    return component.theme.resolveLink ?? this.#host.options.resolveLink;
  }

  #inlineHtml(component: NativeMarkdown, tokens: Token[], style?: unknown): string {
    const theme = component.theme;
    return renderInlineHtml(tokens, (run) => this.#host.native.renderInline.call(component, run, style), {
      bold: (text) => theme.bold(text),
      italic: (text) => theme.italic(text),
      underline: (text) => theme.underline(text),
      strikethrough: (text) => theme.strikethrough(text),
      code: (text) => theme.code(text),
      link: (text, href) => this.#htmlLink(component, text, href),
    });
  }

  #htmlLink(component: NativeMarkdown, text: string, href: string): string {
    const theme = component.theme,
      tui = this.#host.tui;
    const target = linkTarget(href, this.#resolver(component));
    if (target.kind === "refused") return `${text}${theme.linkUrl(" (unsupported link)")}`;
    const clickable = target.url !== undefined && tui.getCapabilities().hyperlinks;
    const shown = tui.stripTerminalSequences(text);
    const printed =
      (!clickable || theme.showLinkUrls) && shown !== href && `mailto:${shown}` !== href
        ? theme.linkUrl(` (${href})`)
        : "";
    if (target.url === undefined) return text + printed;
    const styled = theme.link(theme.underline(text));
    return (clickable ? tui.hyperlink(styled, target.url) : styled) + printed;
  }

  #link(component: NativeMarkdown, link: Token): Token {
    const token = link.tokens ? { ...link, tokens: insideLink(link.tokens) } : link;
    const href = token.href ?? "";
    // Pi looks for the file of a path itself. Only an encoded path has a second spelling, which has to be found first.
    const looksItself = component.theme.resolveLink !== undefined;
    const target = linkTarget(href, looksItself && !href.includes("%") ? undefined : this.#resolver(component));
    if (target.kind === "refused") return this.#refusedLink(token);
    // A plain theme knows no working directory and gets the resolved address. The encoded form of an address is only
    // for the hyperlink: a terminal without them prints it as it was written.
    let next: string | undefined;
    if (target.kind === "path") next = looksItself ? target.href : target.url;
    else if (this.#host.tui.getCapabilities().hyperlinks) next = target.url;
    return next === undefined || next === href
      ? token
      : { ...token, href: next, text: token.text === href ? next : token.text };
  }

  #refusedLink(token: Token): Token {
    return {
      type: "text",
      raw: token.raw,
      text: `${this.#host.tui.stripTerminalSequences(token.text || "Link")} (unsupported link)`,
    };
  }

  #imageReference(component: NativeMarkdown, token: Token): Token {
    const href = token.href ?? "";
    const target: LinkTarget = href.startsWith("data:")
      ? { kind: "refused" }
      : linkTarget(href, this.#resolver(component));
    const label = this.#host.tui.stripTerminalSequences(token.text || "Image");
    const text = `▧ ${label}`;
    if (target.kind === "refused" || target.url === undefined) {
      return {
        type: "text",
        raw: token.raw,
        text: text + (href.startsWith("data:") ? " (embedded image)" : " (image reference)"),
      };
    }
    return { type: "link", raw: token.raw, href: target.url, text, tokens: [{ type: "text", raw: label, text }] };
  }

  #codeSpan(component: NativeMarkdown, token: Token): Token {
    if (token.linked || this.#host.options.fileLinks?.() === false || !this.#host.tui.getCapabilities().hyperlinks)
      return token;
    const url = codePath(token.text ?? "", this.#resolver(component));
    return url === undefined
      ? token
      : { type: "text", raw: token.raw, text: this.#host.tui.hyperlink(component.theme.code(token.text ?? ""), url) };
  }

  #inlineToken(component: NativeMarkdown, frame: Frame, token: Token, inlineWidth: number): Token {
    if (token.type === "latex") return this.#formulas.inlineMath(component, frame, token, inlineWidth);
    if (token.type === "link") return this.#link(component, token);
    if (token.type === "image") return this.#imageReference(component, token);
    if (token.type === "codespan") return this.#codeSpan(component, token);
    if (token.type === "text" && !token.tokens?.length && token.text?.includes("&"))
      return { ...token, text: decodeReferences(token.text) };
    return token;
  }

  render(component: NativeMarkdown, tokens: Token[], style?: unknown): string {
    const frame = this.#host.frameOf(component);
    if (!this.#host.options.enabled() || !frame) return this.#host.native.renderInline.call(component, tokens, style);
    const labeled = this.#host.options.cjkBold?.() === false ? tokens : recoverLabelBold(tokens);
    let changed: Token[] | undefined;
    let html = false;
    let apart = false;
    for (let i = 0; i < labeled.length; i++) {
      const token = labeled[i]!;
      if (token.type === "html") html = true;
      let next = this.#inlineToken(component, frame, token, frame.inlineWidth);
      if (next.picture) apart = true;
      if (next !== token && token.type === "latex") next = resuming(next, style);
      if (next !== token) {
        changed ??= labeled.slice();
        changed[i] = next;
      }
    }
    const safe = apart ? setApart(changed!, frame, this.#depth > 0, this.#host.tui.visibleWidth) : (changed ?? labeled);
    // A list item wraps its text in a token that stands for the whole line.
    const nested = !(safe.length === 1 && safe[0]!.type === "text");
    if (nested) this.#depth++;
    try {
      return html && this.#host.options.html?.() !== false
        ? this.#inlineHtml(component, safe, style)
        : this.#host.native.renderInline.call(component, safe, style);
    } finally {
      if (nested) this.#depth--;
    }
  }
}
