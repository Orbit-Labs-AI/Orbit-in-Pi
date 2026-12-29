import type { MarkdownTransformContext } from "@earendil-works/pi-coding-agent";
import { codeFence } from "../files/code-fence.ts";
import type { MathRequest } from "../pictures/math-cache.ts";
import { ImageLayers } from "../terminal/image-layers.ts";
import { foldedRows } from "../terminal/kitty-wire.ts";
import { KittyTransport } from "../terminal/kitty.ts";
import { panel, type Token } from "./layout.ts";
import { createTextMathRenderer } from "./math-text.ts";
import { PendingMath, type Preview } from "./pending-math.ts";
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
/** The widest picture of a formula, in cells. */
const MAX_COLUMNS = 200;
const TAGGED = /\\tag(?![a-zA-Z])/;
/** Formulas are pictures in cells that stand in a text like characters, pictures on rows of their own, or text. */
type Way = "cells" | "rows" | "text";
interface Placed {
  id: number;
  columns: number;
  rows: number;
}
const validCell = (cell: CellSize): boolean =>
  cell.widthPx >= 4 && cell.widthPx <= 256 && cell.heightPx >= 4 && cell.heightPx <= 256;

function cellRequest(formula: {
  source: string;
  foreground: string;
  cell: CellSize;
  maxColumns: number;
  inline: boolean;
  number?: number;
}): MathRequest {
  const { source, foreground, cell, maxColumns, inline, number } = formula;
  return {
    source,
    foreground,
    number,
    emPx: Math.max(8, Math.min(64, cell.heightPx)),
    cells: {
      mode: inline ? "inline" : "display",
      cellWidthPx: cell.widthPx,
      cellHeightPx: cell.heightPx,
      maxColumns,
      maxRows: 32,
    },
  };
}

export class FormulaRenderer {
  readonly #host: RenderHost;
  readonly #copyRoles: CopyRoles;
  readonly #active: () => boolean;
  readonly #textMath: ReturnType<typeof createTextMathRenderer>;
  readonly #images: ImageLayers<KittyTransport>;
  readonly #pending = new PendingMath();
  /** Whether Pi takes a row of a picture for one character of its width. Else it would tear pictures apart. */
  #keepsWhole: boolean | undefined;
  #way: Way | undefined;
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
          enabled: () => this.#ask() === "cells",
          write,
          screen,
          gaveUp,
          forget: (id) => copyRoles.forget(id),
        }),
    );
  }

  /** Ends a drawing: what it knew of the terminal and of formulas on their way can be different in the next. */
  drawn(): void {
    this.#way = undefined;
    this.#pending.clear();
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
    this.#pending.clear();
    this.#images.dispose();
    this.#textMath.dispose();
  }

  #ask(): Way {
    const { options, tui } = this.#host;
    if (!this.#active() || !options.enabled() || !options.images() || !tui.getCapabilities().images) return "text";
    if (!options.placeholders?.()) return "rows";
    if (this.#keepsWhole === undefined) {
      const row = foldedRows(1, 3, 1)[0]!;
      this.#keepsWhole = tui.visibleWidth(row) === 3 && tui.wrapTextWithAnsi(`ab${row}`, 3).length === 2;
    }
    return this.#keepsWhole ? "cells" : "rows";
  }

  /** The terminal is asked once in a drawing: a long chat has thousands of formulas. */
  #drawnAs(way: Way): boolean {
    this.#way ??= this.#ask();
    return this.#way === way;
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
      width < (inline ? 2 : 8) ||
      frame.context.messageType === "assistant-thinking"
    )
      return false;
    return frame.input || frame.images < (frame.draft ? MAX_DRAFT_IMAGES : MAX_COMPONENT_IMAGES);
  }

  /**
   * The picture of a formula for a place with this much room. It is asked for at its own size first, which is the same
   * in a paragraph, a list or a table and after a resize; only one that is too wide there is made to fit. A formula
   * with a number has no size of its own, for that stands at the edge of the place.
   */
  #kittyEquation(
    component: NativeMarkdown,
    frame: Frame,
    formula: { source: string; width: number; inline: boolean; number?: number },
  ): { lines: string[]; columns: number } | Preview | undefined {
    const { source, width, inline, number } = formula;
    if (!this.#equationAdmissible(frame, source, width, inline) || !this.#drawnAs("cells")) return undefined;
    const cell = this.#host.tui.getCellDimensions();
    if (!validCell(cell)) return undefined;
    // Reserve the slot even on a cache miss/failure: partial results must not
    // admit an unbounded number of requests over successive repaints.
    frame.images++;
    const foreground = (frame.mathColor ??= this.#formulaColor(component, frame));
    const upTo = (maxColumns: number) => cellRequest({ source, foreground, cell, maxColumns, inline, number });
    const room = Math.min(MAX_COLUMNS, Math.floor(width));
    const own = upTo(number === undefined && !TAGGED.test(source) ? MAX_COLUMNS : room);
    let key = JSON.stringify(own);
    const preview = !frame.draft && inline && this.#pending.get(key);
    if (preview && (preview.visible || !this.#host.options.visible?.(component))) {
      this.#host.wait(component, own);
      return preview;
    }
    const transport = this.#images[visualScope(frame)];
    const id = transport.id(key);
    if (!id || transport.isPast(id)) return undefined;
    let placed = this.#held(frame, id, room) ?? this.#typeset(frame, own, id, room);
    if (!placed || placed === "wide") {
      const fitted = upTo(room);
      key = JSON.stringify(fitted);
      const fittedId = transport.id(key);
      const held = this.#held(frame, fittedId, room);
      placed = held ?? (placed && this.#typeset(frame, fitted, fittedId, room));
    }
    if (placed === "waiting")
      return this.#pending.preview(this.#host.tui, own, key, inline && !!this.#host.options.visible?.(component));
    if (!placed || placed === "wide") return undefined;
    const { id: shown, columns, rows } = placed;
    this.#copyRoles.formula(shown, inline ? `$${source}$` : `$$${source}$$`, rows > 1);
    return { lines: foldedRows(shown, columns, rows), columns };
  }

  /** A picture the terminal has already, if it fits. */
  #held(frame: Frame, id: number, room: number): Placed | undefined {
    const placed = this.#images[visualScope(frame)].placed(id);
    return placed && placed.columns <= room && this.#admitInput(frame, id) ? { id, ...placed } : undefined;
  }

  /** The draft in the input field shows only so many pictures at once. */
  #admitInput(frame: Frame, id: number): boolean {
    if (!frame.input) return true;
    if (this.#inputIds.size >= MAX_DRAFT_IMAGES && !this.#inputIds.has(id)) {
      this.#host.wait(frame.component);
      return false;
    }
    this.#inputIds.add(id);
    return true;
  }

  #typeset(frame: Frame, request: MathRequest, id: number, room: number): Placed | "wide" | "waiting" | undefined {
    const image = (frame.draft ? this.#host.options.draftMath : this.#host.options.math)?.(
      request,
      () => this.#host.options.visible?.(frame.component) ?? false,
    );
    if (!image || image === "waiting") {
      if (image === "waiting") this.#host.wait(frame.component, frame.draft ? undefined : request);
      return frame.draft ? undefined : image;
    }
    const { data, columns, rows } = image;
    if (!columns || !rows) return undefined;
    if (columns > room) return "wide";
    if (!this.#admitInput(frame, id)) return undefined;
    return this.#images[visualScope(frame)].transmit(id, data, columns, rows) ? { id, columns, rows } : undefined;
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

  #textEquation(component: NativeMarkdown, formula: Omit<Formula, "marker">, width: number): string[] {
    const { source, raw, number } = formula;
    const frame = this.#host.frameOf(component);
    const context = frame?.context;
    const image =
      frame && source.length <= 8192
        ? this.#kittyEquation(component, frame, { source, width, inline: false, number })
        : undefined;
    if (image && "lines" in image) {
      const indent = " ".repeat(Math.max(0, Math.floor((width - image.columns) / 2)));
      return image.lines.map((line) => indent + line);
    }
    this.#hintOnce(context);
    const enhanced =
      !image && !context?.isStreaming && context?.messageType !== "assistant-thinking"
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
    return this.#textEquation(component, formula, Math.max(1, width - component.paddingX * 2)).map(
      (line) => " ".repeat(component.paddingX) + line + " ".repeat(component.paddingX),
    );
  }

  #imageLines(component: NativeMarkdown, frame: Frame, formula: Formula, width: number): string[] {
    if (!frame.context || !this.#drawnAs("rows") || width < 8) {
      return this.#fallback(component, formula, width);
    }
    const cell = this.#host.tui.getCellDimensions();
    const result = this.#host.options.math(
      {
        source: formula.source,
        number: formula.number,
        foreground: this.#host.options.foreground(frame.context),
        emPx: Math.max(8, Math.min(64, cell.heightPx)),
      },
      () => this.#host.options.visible?.(component) ?? false,
    );
    if (!result || result === "waiting" || typeof result.data !== "string") {
      if (result === "waiting") this.#host.wait(component);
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
    if (token.pending && this.#drawnAs("cells")) this.#warm(frame, component);
    if (token.pending || !token.text || !frame.context || component.options.renderLatex === false) return token;
    const image = this.#kittyEquation(component, frame, {
      source: token.text,
      width: inlineWidth,
      inline: true,
      number: frame.numbers.get(token),
    });
    if (!image) return token;
    const { raw } = token;
    if (!("lines" in image))
      return image.text === undefined ? token : { type: "text", raw, formula: true, text: image.text };
    const { lines, columns } = image;
    return lines.length > 1
      ? { type: "text", raw, formula: true, picture: { lines, columns } }
      : { type: "text", raw, formula: true, text: lines[0] };
  }

  #nativeImageMath({ component, frame, token, topLevel }: BlockRender): boolean {
    if (!topLevel || frame.draft || component.defaultTextStyle?.bgColor || frame.inBox) return false;
    if (!token.text || token.text.length > 8192 || !frame.context || frame.context.messageType === "assistant-thinking")
      return false;
    return component.options.renderLatex !== false && this.#drawnAs("rows") && frame.formulas.size < 64;
  }

  #formulaMarker(b: BlockRender, formula: Omit<Formula, "marker">): string[] | undefined {
    const { component, frame, next } = b;
    if (!this.#nativeImageMath(b)) return undefined;
    // The native lexer caches the FINAL transformed source, including
    // transformers registered after ours. Do not collide with their text.
    const marker = freeMarker(component.cachedTokens?.deref()?.source ?? component.text, frame.formulas);
    if (!marker) return undefined;
    frame.formulas.set(marker, { marker, ...formula });
    return spaceAfter([marker], next);
  }

  #warm(frame: Frame, component: NativeMarkdown): void {
    if (
      frame.context?.isStreaming &&
      frame.context.messageType !== "assistant-thinking" &&
      component.options.renderLatex !== false
    )
      this.#host.options.warmMath?.();
  }

  mathBlock(b: BlockRender): string[] | undefined {
    const { component, token, width, next } = b;
    const mathFence = token.type === "code" && token.lang?.trim().toLowerCase() === "math";
    const isMathFence = mathFence && codeFence(token.raw) === "closed";
    if (
      ((token.type === "latexBlock" && token.pending) || (mathFence && !isMathFence)) &&
      (this.#drawnAs("cells") || this.#nativeImageMath(b))
    )
      this.#warm(b.frame, component);
    const completeMath = token.type === "latexBlock" && !token.pending;
    if (!isMathFence && !completeMath) return undefined;
    const raw = isMathFence ? `$$\n${token.text}\n$$` : token.raw;
    const formula = { source: token.text ?? "", raw, number: b.frame.numbers.get(token) };
    const marker = this.#formulaMarker(b, formula);
    if (marker) return marker;
    if (component.options.renderLatex === false) return undefined;
    return spaceAfter(this.#textEquation(component, formula, width), next);
  }
}
