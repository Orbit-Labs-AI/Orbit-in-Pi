import { codeFence } from "../files/code-fence.ts";
import { command } from "../identity.ts";
import { terminalThumbnail, type Thumbnail } from "../pictures/thumbnails.ts";
import { FIRST_COLUMN, PLACEHOLDER, PLACEHOLDER_CELLS } from "../terminal/kitty.ts";
import { sampleBackground } from "./background.ts";
import { createDiagramRenderer } from "./diagrams.ts";
import type { FormulaRenderer } from "./formula-renderer.ts";
import { htmlToMarkdown } from "./html.ts";
import { heading, list, panel, table, type Token } from "./layout.ts";
import {
  spaceAfter,
  visualScope,
  type BlockRender,
  type Frame,
  type NativeMarkdown,
  type RenderHost,
  type Tui,
} from "./render-frame.ts";
import { roleMarker } from "./selection.ts";

/** Nested renders of converted HTML blocks; bounds pathological inputs. */
const MAX_HTML_DEPTH = 4;
/** Mermaid pictures of one answer, as many as the viewer lists. */
const MAX_VISUALS = 64;
function wholeImages(tui: Tui, rows: readonly string[], cells: number): boolean {
  let shown = 0;
  for (const row of rows) {
    if (!row.includes(PLACEHOLDER)) continue;
    for (const [run] of tui.stripTerminalSequences(row).matchAll(PLACEHOLDER_CELLS)) {
      const marks = [...run];
      if (marks[2] !== FIRST_COLUMN) return false;
      shown += marks.filter((mark) => mark === PLACEHOLDER).length;
    }
  }
  return shown === cells;
}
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
  #htmlDepth = 0;

  constructor(host: RenderHost, formulas: FormulaRenderer) {
    this.#host = host;
    this.#formulas = formulas;
  }

  dispose(): void {
    this.#diagrams.dispose();
  }

  render(b: BlockRender): string[] {
    const { component, token, width, next, style } = b;
    const laidOut = this.#layoutToken(b);
    if (laidOut) return laidOut;
    const html = token.type === "html" ? this.#htmlBlock(component, token, width, next) : undefined;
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
    const native = () => this.#host.native.renderToken.call(component, token, width, next, style);
    // Pi wraps these lines after this returns; a formula image that would be cut there is one cut here.
    return this.#whole(b.frame, native, (lines) =>
      lines.flatMap((line) => this.#host.tui.wrapTextWithAnsi(line, Math.max(1, width))),
    );
  }

  /**
   * A block whose inline formula images stay in one piece. Images move to the next line like words; where a cell or a
   * long word would still cut one, this block alone is drawn again with its formulas as text.
   */
  #whole(frame: Frame, draw: () => string[], layout: (lines: string[]) => string[] = (lines) => lines): string[] {
    const before = frame.inlineCells;
    const lines = draw();
    const placed = frame.inlineCells - before;
    if (!placed || frame.inlineDisabled || wholeImages(this.#host.tui, layout(lines), placed)) return lines;
    frame.inlineDisabled = true;
    try {
      return draw();
    } finally {
      frame.inlineDisabled = false;
    }
  }

  #layoutToken({ component, frame, token, width, next, style }: BlockRender): string[] | undefined {
    if (this.#host.options.layout?.() === false) return undefined;
    if (token.type === "heading") {
      const depth = Math.max(1, Math.min(6, token.depth ?? 1));
      return spaceAfter(
        this.#whole(frame, () =>
          heading(this.#host.tui, component.theme, {
            level: depth,
            width,
            lines: this.#host.native.renderToken.call(
              component,
              { ...token, depth: Math.min(2, depth) },
              width,
              undefined,
              style,
            ),
          }),
        ),
        next,
      );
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
    const roles = frame.copyRoles.length;
    return spaceAfter(
      this.#whole(frame, () => {
        frame.copyRoles.length = roles;
        return table(this.#host.tui, token, {
          width,
          theme: component.theme,
          inline: (tokens) => component.renderInlineTokens(tokens, style),
          open: this.#host.options.frames?.() === "open",
          roles: frame.copyRoles,
        });
      }),
      next,
    );
  }

  #htmlBlock(component: NativeMarkdown, token: Token, width: number, next?: string): string[] | undefined {
    if (this.#host.options.html?.() === false || this.#htmlDepth >= MAX_HTML_DEPTH) return undefined;
    const markdown = htmlToMarkdown(token.raw);
    if (!markdown) return spaceAfter([], next);
    const nested = new this.#host.tui.Markdown(markdown, 0, 0, component.theme, component.defaultTextStyle, {
      ...component.options,
      transform: undefined,
    });
    this.#htmlDepth++;
    try {
      return spaceAfter([...nested.render(width)], next);
    } finally {
      this.#htmlDepth--;
    }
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

  #codeBlock(b: BlockRender): string[] {
    const { component, token, width, next } = b;
    const lang = token.lang?.split(/\s+/)[0] || "code";
    const isMermaid = lang.toLowerCase() === "mermaid";
    const complete = isMermaid && codeFence(token.raw) === "closed";
    const preview = complete ? this.#mermaidPreview(b) : undefined;
    if (preview) return preview;
    const drawing = complete ? this.#mermaidDrawing(b) : undefined;
    if (drawing?.lines) return this.#drawingLines(b, drawing.label, drawing.lines);
    const label = drawing?.label ?? (isMermaid ? "Mermaid · source" : lang);
    const theme = component.theme;
    const code = token.text ?? "";
    const highlighted =
      theme.highlightCode?.(code, token.lang) ?? code.split("\n").map((line) => theme.codeBlock(line));
    return spaceAfter(
      panel(this.#host.tui, { width, label, content: highlighted, paint: this.#host.paint(component), code: true }),
      next,
    );
  }
}
