import type { MarkdownTransformContext } from "@earendil-works/pi-coding-agent";
import { codeFence } from "../files/code-fence.ts";
import type { MathRequest } from "../pictures/math-cache.ts";
import { ImageLayers } from "../terminal/image-layers.ts";
import { KittyTransport } from "../terminal/kitty.ts";
import { panel, type Token } from "./layout.ts";
import { createTextMathRenderer } from "./math-text.ts";
import {
  visualScope,
  freeMarker,
  spaceAfter,
  type BlockRender,
  type CellSize,
  type Formula,
  type Frame,
  type NativeMarkdown,
  type RenderHost,
} from "./render-frame.ts";
import type { CopyRoles } from "./selection.ts";

/** Formula images of one answer: far more than people write, a bound for what a program puts out. */
export const MAX_COMPONENT_IMAGES = 1024;
const MAX_DRAFT_IMAGES = 32;
const validCell = (cell: CellSize): boolean =>
  cell.widthPx >= 4 && cell.widthPx <= 256 && cell.heightPx >= 4 && cell.heightPx <= 256;

function cellRequest(formula: {
  source: string;
  foreground: string;
  cell: CellSize;
  maxColumns: number;
  inline: boolean;
}): MathRequest {
  const { source, foreground, cell, maxColumns, inline } = formula;
  return {
    source,
    foreground,
    emPx: Math.max(8, Math.min(64, cell.heightPx)),
    cells: {
      mode: inline ? "inline" : "display",
      cellWidthPx: cell.widthPx,
      cellHeightPx: cell.heightPx,
      maxColumns,
      maxRows: inline ? 1 : 32,
    },
  };
}

export class FormulaRenderer {
  readonly #host: RenderHost;
  readonly #copyRoles: CopyRoles;
  readonly #active: () => boolean;
  readonly #textMath: ReturnType<typeof createTextMathRenderer>;
  readonly #images: ImageLayers<KittyTransport>;
  #hinted = false;
  #inputIds = new Set<number>();

  constructor(host: RenderHost, copyRoles: CopyRoles, active: () => boolean) {
    this.#host = host;
    this.#copyRoles = copyRoles;
    this.#active = active;
    this.#textMath = createTextMathRenderer(host.tui.visibleWidth);
    const { sequence: write, screen, gaveUp } = host.options;
    this.#images = new ImageLayers(
      () =>
        new KittyTransport({
          enabled: () => this.placeholderMath(),
          write,
          screen,
          gaveUp,
          forget: (id) => copyRoles.forget(id),
        }),
    );
  }

  renew(): void {
    this.#images.renew();
  }

  reset(): void {
    this.#inputIds.clear();
    for (const layer of this.#images.all) layer.reset();
  }

  resetDraft(): void {
    this.#images.draft.reset();
  }

  resetInput(): void {
    this.#inputIds.clear();
    this.#images.input.reset();
  }

  retainInput(rows: readonly string[]): void {
    this.#inputIds = this.#images.input.retain(rows);
  }

  attach(terminal: { write(text: string): void }): void {
    this.#images.attach(terminal);
  }

  status(): ReturnType<KittyTransport["status"]> {
    return this.#images.transcript.status();
  }

  dispose(): void {
    this.#images.dispose();
    this.#textMath.dispose();
  }

  placeholderMath(): boolean {
    if (!this.#active() || !this.#host.options.enabled() || !this.#host.options.images()) return false;
    return this.#host.options.placeholders?.() === true;
  }

  #formulaColor(component: NativeMarkdown, frame: Frame): string {
    try {
      const match = /\x1b\[38;2;(\d+);(\d+);(\d+)m/.exec(component.applyDefaultStyle("x"));
      if (match)
        return (
          "#" +
          [match[1], match[2], match[3]]
            .map((value) => Math.min(255, Number(value)).toString(16).padStart(2, "0"))
            .join("")
        );
    } catch {
      /* Fall back to the message-type theme color. */
    }
    return this.#host.options.foreground(
      frame.context ?? { messageType: "assistant", isStreaming: false, availableWidth: frame.inlineWidth },
    );
  }

  #equationAdmissible(frame: Frame, source: string, width: number, inline: boolean): boolean {
    if (
      !frame.context ||
      source.length > 8192 ||
      width < (inline ? 6 : 8) ||
      frame.context.messageType === "assistant-thinking"
    )
      return false;
    if (inline && frame.inlineDisabled) return false;
    return frame.input || frame.images < (frame.draft ? MAX_DRAFT_IMAGES : MAX_COMPONENT_IMAGES);
  }

  #kittyEquation(
    component: NativeMarkdown,
    frame: Frame,
    formula: { source: string; width: number; inline: boolean },
  ): { lines: string[]; columns: number } | undefined {
    const { source, width, inline } = formula;
    if (!this.#equationAdmissible(frame, source, width, inline) || !this.placeholderMath()) return undefined;
    const cell = this.#host.tui.getCellDimensions();
    if (!validCell(cell)) return undefined;
    // Reserve the slot even on a cache miss/failure: partial results must not
    // admit an unbounded number of requests over successive repaints.
    frame.images++;
    const maxColumns = Math.max(1, Math.min(inline ? 24 : 200, Math.floor(width)));
    const request = cellRequest({ source, foreground: this.#formulaColor(component, frame), cell, maxColumns, inline });
    const transport = this.#images[visualScope(frame)],
      id = transport.id(JSON.stringify(request));
    if (!id || transport.isPast(id)) return undefined;
    if (frame.input) {
      if (this.#inputIds.size >= MAX_DRAFT_IMAGES && !this.#inputIds.has(id)) {
        this.#host.wait(frame.component);
        return;
      }
      this.#inputIds.add(id);
    }
    const placed = transport.placed(id) ?? this.#typeset(frame, request, id);
    const lines = placed && transport.placeholders(id, placed.columns, placed.rows);
    if (!lines) return undefined;
    this.#copyRoles.formula(id, source, !inline);
    if (inline) frame.inlineCells += placed.columns;
    return { lines, columns: placed.columns };
  }

  #typeset(frame: Frame, request: MathRequest, id: number): { columns: number; rows: number } | undefined {
    const image = (frame.draft ? this.#host.options.draftMath : this.#host.options.math)?.(
      request,
      () => this.#host.options.visible?.(frame.component) ?? false,
    );
    if (!image) this.#host.wait(frame.component);
    if (!image?.columns || !image.rows || image.columns > (request.cells?.maxColumns ?? 0)) return undefined;
    return this.#images[visualScope(frame)].transmit(id, image.data, image.columns, image.rows)
      ? { columns: image.columns, rows: image.rows }
      : undefined;
  }

  #hintOnce(context: MarkdownTransformContext | undefined): void {
    if (this.#hinted || !context || this.#host.tui.getCapabilities().images) return;
    this.#hinted = true;
    this.#host.options.hint?.();
  }

  #centeredRows(component: NativeMarkdown, rows: string[] | undefined, width: number): string[] | undefined {
    if (!rows) return undefined;
    const columns = Math.max(0, ...rows.map((line) => this.#host.tui.visibleWidth(line)));
    if (columns > width) return undefined;
    // Center the whole expression together, not its individual rows.
    const indent = " ".repeat(Math.max(0, Math.floor((width - columns) / 2)));
    return rows.map((line) => indent + component.applyDefaultStyle(line.trimEnd()));
  }

  /**
   * Reflowing a two-dimensional fraction/matrix destroys its meaning. A narrow viewport gets an explicitly labeled
   * linear form, or intact TeX.
   */
  #equationPanel(
    component: NativeMarkdown,
    formula: { source: string; raw: string; width: number; hasNative: boolean },
  ): string[] {
    const { source, raw, width, hasNative } = formula;
    const compact = hasNative ? this.#host.tui.renderLatex(source, { display: false }) : undefined;
    if (compact && !compact.includes("\n")) {
      return panel(this.#host.tui, {
        width,
        label: "Equation · compact",
        content: this.#host.tui.wrapTextWithAnsi(component.applyDefaultStyle(compact), Math.max(1, width - 4)),
        paint: this.#host.paint(component),
      });
    }
    return panel(this.#host.tui, {
      width,
      label: "Equation · source",
      content: this.#host.tui
        .stripTerminalSequences(raw.trim())
        .split("\n")
        .map((line) => component.applyDefaultStyle(line)),
      paint: this.#host.paint(component),
    });
  }

  #textEquation(component: NativeMarkdown, source: string, raw: string, width: number): string[] {
    const frame = this.#host.frameOf(component);
    const context = frame?.context;
    const image =
      frame && source.length <= 8192
        ? this.#kittyEquation(component, frame, { source, width, inline: false })
        : undefined;
    if (image) {
      const indent = " ".repeat(Math.max(0, Math.floor((width - image.columns) / 2)));
      return image.lines.map((line) => indent + line);
    }
    this.#hintOnce(context);
    const enhanced =
      !context?.isStreaming && context?.messageType !== "assistant-thinking"
        ? this.#textMath.render(source, width, component)
        : undefined;
    const native =
      !enhanced && source.length <= 8192 ? this.#host.tui.renderLatex(source, { display: true }) : undefined;
    return (
      this.#centeredRows(component, enhanced?.lines ?? native?.split("\n"), width) ??
      this.#equationPanel(component, { source, raw, width, hasNative: native !== undefined })
    );
  }

  #fallback(component: NativeMarkdown, formula: Formula, width: number): string[] {
    return this.#textEquation(component, formula.source, formula.raw, Math.max(1, width - component.paddingX * 2)).map(
      (line) => " ".repeat(component.paddingX) + line + " ".repeat(component.paddingX),
    );
  }

  #imageLines(component: NativeMarkdown, frame: Frame, formula: Formula, width: number): string[] {
    if (!frame.context || !this.#host.options.images() || !this.#host.tui.getCapabilities().images || width < 8) {
      return this.#fallback(component, formula, width);
    }
    const cell = this.#host.tui.getCellDimensions();
    const result = this.#host.options.math(
      {
        source: formula.source,
        foreground: this.#host.options.foreground(frame.context),
        emPx: Math.max(8, Math.min(64, cell.heightPx)),
      },
      () => this.#host.options.visible?.(component) ?? false,
    );
    if (!result) {
      this.#host.wait(component);
      return this.#fallback(component, formula, width);
    }
    // MathCache returns a defensive object copy. Compare immutable raster
    // content, not wrapper identity, or every repaint allocates a new host ID.
    if (
      !formula.image ||
      formula.imageData?.data !== result.data ||
      formula.imageData?.widthPx !== result.widthPx ||
      formula.imageData?.heightPx !== result.heightPx
    ) {
      formula.imageData = result;
      formula.image = new this.#host.tui.Image(
        result.data,
        "image/png",
        { fallbackColor: (text) => text },
        {
          maxWidthCells: Math.max(1, Math.ceil(result.widthPx / (2 * cell.widthPx))),
          maxHeightCells: Math.min(32, Math.max(1, Math.ceil(result.heightPx / (2 * cell.heightPx)))),
        },
        result,
      );
    }
    const available = Math.max(3, width - component.paddingX * 2);
    const lines = formula.image.render(available);
    const naturalColumns = Math.min(Math.max(1, available - 2), Math.ceil(result.widthPx / (2 * cell.widthPx)));
    const offset = component.paddingX + Math.max(0, Math.floor((available - naturalColumns) / 2));
    // Images use the same quiet, centered presentation as text equations.
    // Reservation rows stay EXACTLY empty for the fullscreen cropper.
    return lines.map((line) => (line ? " ".repeat(offset) + line : ""));
  }

  formulaRows(component: NativeMarkdown, frame: Frame, line: string, width: number): string[] {
    const formula = frame.formulas.get(this.#host.tui.stripTerminalSequences(line).trim());
    return formula ? this.#imageLines(component, frame, formula, width) : [line];
  }

  inlineMath(component: NativeMarkdown, frame: Frame, token: Token, inlineWidth: number): Token {
    if (token.pending || !token.text || !frame.context || component.options.renderLatex === false) return token;
    const image = this.#kittyEquation(component, frame, { source: token.text, width: inlineWidth, inline: true });
    return image?.lines.length === 1 ? { type: "text", raw: token.raw, text: image.lines[0] } : token;
  }

  #nativeImageMath({ component, frame, token, topLevel }: BlockRender): boolean {
    if (!topLevel || frame.draft || component.defaultTextStyle?.bgColor || frame.inBox) return false;
    if (!token.text || token.text.length > 8192 || !frame.context || frame.context.messageType === "assistant-thinking")
      return false;
    return (
      !this.placeholderMath() &&
      component.options.renderLatex !== false &&
      this.#host.options.images() &&
      Boolean(this.#host.tui.getCapabilities().images) &&
      frame.formulas.size < 64
    );
  }

  #formulaMarker(b: BlockRender, raw: string): string[] | undefined {
    const { component, frame, token, next } = b;
    if (!this.#nativeImageMath(b)) return undefined;
    // The native lexer caches the FINAL transformed source, including
    // transformers registered after ours. Do not collide with their text.
    const marker = freeMarker(component.cachedTokens?.deref()?.source ?? component.text, frame.formulas);
    if (!marker) return undefined;
    frame.formulas.set(marker, { marker, source: token.text ?? "", raw });
    return spaceAfter([marker], next);
  }

  mathBlock(b: BlockRender): string[] | undefined {
    const { component, token, width, next } = b;
    const isMathFence =
      token.type === "code" && token.lang?.trim().toLowerCase() === "math" && codeFence(token.raw) === "closed";
    const completeMath = token.type === "latexBlock" && !token.pending;
    if (!isMathFence && !completeMath) return undefined;
    const raw = isMathFence ? `$$\n${token.text}\n$$` : token.raw;
    const marker = this.#formulaMarker(b, raw);
    if (marker) return marker;
    if (component.options.renderLatex === false) return undefined;
    return spaceAfter(this.#textEquation(component, token.text ?? "", raw, width), next);
  }
}
