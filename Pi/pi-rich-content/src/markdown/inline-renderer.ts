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

export class InlineRenderer {
  readonly #host: RenderHost;
  readonly #formulas: FormulaRenderer;

  constructor(host: RenderHost, formulas: FormulaRenderer) {
    this.#host = host;
    this.#formulas = formulas;
  }

  /** Pi's own resolver from the component's theme; components with a plain theme (cards, the input) use the session's. */
  #resolver(component: NativeMarkdown): LinkResolver {
    return component.theme.resolveLink ?? this.#host.options.resolveLink ?? (() => undefined);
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
    const target = linkTarget(href, this.#resolver(component));
    if (target.kind === "refused") return this.#refusedLink(token);
    // Pi resolves a path itself; a plain theme knows no working directory and gets the resolved address. The encoded
    // form of an address is only for the hyperlink: a terminal without them prints it as it was written.
    let next: string | undefined;
    if (target.kind === "path") next = component.theme.resolveLink ? target.href : target.url;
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
    // Inline rasters have one row. Keep them narrow enough for prose, table
    // cells and list content; longer expressions keep Pi's Unicode text.
    const inlineWidth = Math.max(1, Math.min(24, frame.inlineWidth - 2));
    const labeled = this.#host.options.cjkBold?.() === false ? tokens : recoverLabelBold(tokens);
    const safe = labeled.map((token) => this.#inlineToken(component, frame, token, inlineWidth));
    if (this.#host.options.html?.() !== false && safe.some((token) => token.type === "html"))
      return this.#inlineHtml(component, safe, style);
    return this.#host.native.renderInline.call(component, safe, style);
  }
}
