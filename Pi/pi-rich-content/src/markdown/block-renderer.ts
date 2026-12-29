import { codeFence } from "../files/code-fence.ts";
import { command } from "../identity.ts";
import { terminalThumbnail, type Thumbnail } from "../pictures/thumbnails.ts";
import { placements, unfolded } from "../terminal/kitty-wire.ts";
import { sampleBackground } from "./background.ts";
import { createDiagramRenderer } from "./diagrams.ts";
import { numberEquations } from "./equation-numbers.ts";
import type { FormulaRenderer } from "./formula-renderer.ts";
import { htmlToMarkdown } from "./html.ts";
import { heading, headingPrefix, list, panel, type Token } from "./layout.ts";
import {
  spaceAfter,
  visualScope,
  type BlockRender,
  type Frame,
  type NativeMarkdown,
  type RenderHost,
} from "./render-frame.ts";
import { roleMarker } from "./selection.ts";
import { table } from "./tables.ts";

/** Mermaid pictures of one answer, as many as the viewer lists. */
const MAX_VISUALS = 64;
/** The name a fence gives its code behind the language. */
const TITLE = /\s(?:title|file|filename)=["']?([^"'}]+)/;
/** The longest word a column of Pi's own tables keeps whole, while there is room for the words of all columns. */
const PI_WORD = 30;
type Place = Pick<Frame, "depth" | "html" | "inlineWidth" | "inlineFlush" | "inlineLed">;
type Drawing = ReturnType<ReturnType<typeof createDiagramRenderer>["render"]>;

function isPictureParagraph(token: Token): token is Token & { tokens: Token[] } {
  return (
    token.type === "paragraph" &&
    Boolean(token.tokens?.some((child) => child.type === "image")) &&
    Boolean(
      token.tokens?.every(
        (child) => child.type === "image" || child.type === "br" || (child.type === "text" && !child.text?.trim()),
      ),
    )
  );
}

export class BlockRenderer {
  readonly #host: RenderHost;
  readonly #formulas: FormulaRenderer;
  readonly #diagrams = createDiagramRenderer();

  constructor(host: RenderHost, formulas: FormulaRenderer) {
    this.#host = host;
    this.#formulas = formulas;
  }

  dispose(): void {
    this.#diagrams.dispose();
  }

  render(b: BlockRender): string[] {
    const { component, token, width, next, style } = b;
    if (token.type === "space" || token.type === "hr")
      return this.#host.native.renderToken.call(component, token, width, next, style);
    const laidOut = this.#layoutToken(b);
    if (laidOut) return laidOut;
    const html = token.type === "html" ? this.#htmlBlock(b) : undefined;
    if (html) return html;
    if (isPictureParagraph(token)) {
      return spaceAfter(
        token.tokens
          .filter((child) => child.type === "image")
          .flatMap((child) => this.#answerPicture(component, child, width, style)),
        next,
      );
    }
    const math = this.#formulas.mathBlock(b);
    if (math) return math;
    if (token.type === "code") return this.#codeBlock(b);
    if (token.type === "blockquote") return this.#quoteLines(b);
    if (token.type === "table") return this.#nativeTable(b);
    // Pi writes the marks of a lower heading before its text.
    return this.#native(b, { inlineLed: token.type === "heading" && (token.depth ?? 1) > 2 });
  }

  #native({ component, frame, token, width, next, style }: BlockRender, place: Partial<Place>): string[] {
    return this.#within(frame, place, () => this.#host.native.renderToken.call(component, token, width, next, style));
  }

  /**
   * Only Pi knows how wide the columns of its own table get. Where one is too narrow, a formula would push the border
   * aside, or what stands beside its middle row would come between its rows. Then the formulas stay text.
   */
  #nativeTable(b: BlockRender): string[] {
    const { visibleWidth } = this.#host.tui;
    const count = b.token.header?.length || 1;
    const share = Math.floor((b.width - 3 * count - 1) / count);
    const lines = this.#native(b, { inlineWidth: Math.min(PI_WORD, share), inlineFlush: true });
    const pictures = lines.map((line) => [...placements(unfolded(line))]);
    const whole = pictures.every(
      (row, y) =>
        !row.length ||
        (visibleWidth(lines[y]!) === visibleWidth(lines[0]!) &&
          row.every(
            ({ id, row: part }) => !part || pictures[y - 1]!.some((up) => up.id === id && up.row === part - 1),
          )),
    );
    return whole ? lines : this.#native(b, { inlineWidth: 0 });
  }

  /** Draws something in a place of its own within its block. */
  #within<T>(frame: Frame, place: Partial<Place>, draw: () => T): T {
    const { depth, html, inlineWidth, inlineFlush, inlineLed } = frame;
    Object.assign(frame, place);
    try {
      return draw();
    } finally {
      Object.assign(frame, { depth, html, inlineWidth, inlineFlush, inlineLed });
    }
  }

  #layoutToken({ component, frame, token, width, next, style }: BlockRender): string[] | undefined {
    if (this.#host.options.layout?.() === false) return undefined;
    if (token.type === "heading") {
      const depth = Math.max(1, Math.min(6, token.depth ?? 1));
      const native = { ...token, depth: Math.min(2, depth) };
      const inlineWidth = Math.max(1, width - headingPrefix(depth, width).length);
      const lines = this.#within(frame, { inlineWidth, inlineFlush: true }, () =>
        this.#host.native.renderToken.call(component, native, width, undefined, style),
      );
      const title = { level: depth, width, lines, roles: frame.copyRoles };
      return spaceAfter(heading(this.#host.tui, component.theme, title), next);
    }
    if (token.type === "list") {
      return list(
        {
          tui: this.#host.tui,
          width,
          theme: component.theme,
          render: (child, childWidth) => component.renderToken(child, childWidth, undefined, style),
          preserve: component.options.preserveOrderedListMarkers === true,
        },
        token,
      );
    }
    if (token.type !== "table") return undefined;
    return spaceAfter(
      table(this.#host.tui, token, {
        width,
        theme: component.theme,
        inline: (tokens, inlineWidth) =>
          this.#within(frame, { inlineWidth, inlineFlush: true, inlineLed: false }, () =>
            component.renderInlineTokens(tokens, style),
          ),
        open: this.#host.options.frames?.() === "open",
        roles: frame.copyRoles,
      }),
      next,
    );
  }

  /** The blocks an HTML block stands for, where it stands. They belong to its component like all others there. */
  #htmlBlock({ component, frame, token, width, next, style, topLevel }: BlockRender): string[] | undefined {
    if (this.#host.options.html?.() === false || frame.html !== undefined) return undefined;
    const blocks = this.#blocksOf(component, htmlToMarkdown(token.raw));
    if (!blocks) return undefined;
    if (!topLevel) for (const block of blocks) numberEquations(component, frame, block);
    const place = { depth: frame.depth - 1, html: { raw: token.raw, convert: htmlToMarkdown } };
    const rows = this.#within(frame, place, () =>
      blocks.flatMap((block, index) => component.renderToken(block, width, blocks[index + 1]?.type, style)),
    );
    return rows.length ? spaceAfter(rows, next) : rows;
  }

  /** What Pi's lexer finds in a text. It only reads what a component draws, so this one draws nothing. */
  #blocksOf({ theme }: NativeMarkdown, markdown: string): Token[] | undefined {
    if (!markdown) return [];
    const reader = new this.#host.tui.Markdown(markdown, 0, 0, theme) as unknown as NativeMarkdown;
    reader.renderToken = () => [];
    this.#host.native.render.call(reader, 1);
    return reader.cachedTokens?.deref()?.tokens;
  }

  /** `render.images off` keeps answer images as labeled references. */
  #answerPicture(component: NativeMarkdown, token: Token, width: number, style?: unknown): string[] {
    if (this.#host.options.answerImages?.() !== false) return this.#picture(component, token, width, style);
    const reference = this.#host.tui.wrapTextWithAnsi(
      component.renderInlineTokens([token], style),
      Math.max(1, width - 4),
    );
    return panel(this.#host.tui, {
      width,
      label: "Image · reference",
      content: reference,
      paint: this.#host.paint(component),
    });
  }

  #thumbnail(component: NativeMarkdown, href: string, inner: number): Thumbnail | undefined {
    const cell = this.#host.tui.getCellDimensions();
    const thumbnail = this.#host.options.thumbnail?.(
      href,
      Math.min(64, inner),
      (2 * cell.widthPx) / cell.heightPx,
      () => this.#host.options.visible?.(component) ?? false,
    );
    if (!thumbnail) this.#host.wait(component);
    return thumbnail;
  }

  #picture(component: NativeMarkdown, token: Token, width: number, style?: unknown): string[] {
    const inner = Math.max(1, width - 4);
    const reference = this.#host.tui.wrapTextWithAnsi(component.renderInlineTokens([token], style), inner);
    const frame = this.#host.frameOf(component);
    const live = !frame?.draft && !frame?.context?.isStreaming && frame?.context?.messageType !== "assistant-thinking";
    // Draft image cards must come through DraftImages, never transcript access.
    if (this.#host.options.visual && frame && live) {
      const bitmap = this.#host.options.visual(
        { kind: "image", source: token.href ?? "" },
        inner,
        visualScope(frame),
        () => this.#host.wait(component),
        () => this.#host.options.visible?.(component) ?? false,
      );
      return panel(this.#host.tui, {
        width,
        label: "Image",
        content: [...bitmap, ...reference],
        paint: this.#host.paint(component),
      });
    }
    const thumbnail = width >= 12 && live ? this.#thumbnail(component, token.href ?? "", inner) : undefined;
    if (!thumbnail)
      return panel(this.#host.tui, {
        width,
        label: "Image · reference",
        content: reference,
        paint: this.#host.paint(component),
      });
    const bitmap = terminalThumbnail(
      this.#host.tui,
      thumbnail,
      frame?.canvas ?? sampleBackground(this.#host.paint(component).background)?.rgb,
    );
    const indent = " ".repeat(Math.max(0, Math.floor((inner - thumbnail.columns) / 2)));
    return panel(this.#host.tui, {
      width,
      label: "Image · thumbnail",
      content: [...bitmap.map((line) => indent + line), "", ...reference],
      paint: this.#host.paint(component),
    });
  }

  /** Pi's own quote rows, marked so a copy leaves out the quote bar. */
  #quoteLines({ component, frame, token, width, next, style }: BlockRender): string[] {
    const marker = roleMarker(frame.copyRoles.push({ kind: "quote" }) - 1);
    return this.#host.native.renderToken
      .call(component, token, width, next, style)
      .map((line) => (line ? marker + line : line));
  }

  #mermaidPreview({ component, frame, token, width, next }: BlockRender): string[] | undefined {
    if (
      !this.#host.options.visual ||
      this.#host.options.diagrams?.(frame.context?.isStreaming) === false ||
      frame.context?.messageType === "assistant-thinking"
    )
      return undefined;
    const lines =
      frame.visuals++ < MAX_VISUALS
        ? this.#host.options.visual(
            { kind: "mermaid", source: token.text ?? "" },
            Math.max(1, width - 4),
            visualScope(frame),
            () => this.#host.wait(component),
            () => this.#host.options.visible?.(component) ?? false,
          )
        : [`Preview limit · open ${command("view")}`];
    return spaceAfter(
      panel(this.#host.tui, { width, label: "Mermaid", content: lines, paint: this.#host.paint(component) }),
      next,
    );
  }

  #mermaidDrawing({ component, frame, token, width }: BlockRender): Drawing | undefined {
    if (frame.draft || this.#host.options.diagrams?.() === false || frame.context?.isStreaming) return undefined;
    return this.#diagrams.render(token.text ?? "", Math.max(1, width), this.#host.tui, component.theme);
  }

  #drawingLines({ component, width, next }: BlockRender, label: string, lines: string[]): string[] {
    const columns = Math.max(0, ...lines.map((line) => this.#host.tui.visibleWidth(line)));
    if (columns <= width - 4)
      return spaceAfter(
        panel(this.#host.tui, { width, label, content: lines, paint: this.#host.paint(component), center: true }),
        next,
      );
    // Keep a diagram that fits the available text columns rather than
    // rejecting it just because a decorative frame would cost four.
    const theme = component.theme;
    const indent = " ".repeat(Math.max(0, Math.floor((width - columns) / 2)));
    const rule = theme.codeBlockBorder("─".repeat(Math.max(1, width)));
    return spaceAfter(
      [
        theme.codeBlockBorder(this.#host.tui.truncateToWidth(label, width, "")),
        rule,
        ...lines.map((line) => indent + line),
        rule,
      ],
      next,
    );
  }

  /** Code in the colors of the theme, which Pi keeps with the block. */
  #highlighted({ blockHighlightedCode: kept, theme }: NativeMarkdown, { lang, text = "" }: Token): string[] {
    const key = `${lang ?? ""}\0${text}`;
    const known: unknown = kept instanceof Map ? kept.get(key) : undefined;
    if (Array.isArray(known)) return known;
    const lines = theme.highlightCode?.(text, lang) ?? text.split("\n").map((line) => theme.codeBlock(line));
    if (kept instanceof Map) kept.set(key, lines);
    return lines;
  }

  #codeBlock(b: BlockRender): string[] {
    const { component, frame, token, width, next } = b;
    const lang = token.lang?.split(/\s+/)[0] || "code";
    const [, title] = TITLE.exec(token.lang ?? "") ?? [];
    const isMermaid = lang.toLowerCase() === "mermaid";
    const complete = isMermaid && codeFence(token.raw) === "closed";
    const preview = complete ? this.#mermaidPreview(b) : undefined;
    if (preview) return preview;
    const drawing = complete ? this.#mermaidDrawing(b) : undefined;
    if (drawing?.lines) return this.#drawingLines(b, drawing.label, drawing.lines);
    return spaceAfter(
      panel(this.#host.tui, {
        width,
        label: drawing?.label ?? (isMermaid ? "Mermaid · source" : [lang, title].filter(Boolean).join(" · ")),
        content: this.#highlighted(component, token),
        paint: this.#host.paint(component),
        code: { raw: token.raw, within: frame.html },
      }),
      next,
    );
  }
}
