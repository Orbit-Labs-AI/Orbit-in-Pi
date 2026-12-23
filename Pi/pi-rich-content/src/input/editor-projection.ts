import { editorBlocks, lineOffsets, MAX_DRAFT, type EditorBlock } from "./editor-document.ts";
import type { NativeEditor, RenderedBlock, RichInputOptions, Tui, VisualLayout, VisualRow } from "./editor-host.ts";
interface BlockRow extends VisualRow {
  block: EditorBlock;
}
interface DraftDocument {
  lines: readonly string[];
  source: string | undefined;
  blocks: EditorBlock[] | undefined;
  offsets: number[];
}
const IMAGE_ESCAPE = /\x1b_G|\x1b\]1337;/;
function cleanRow(tui: Tui, row: string, width: number): string {
  // In-field links are edited by clicking, not opened by terminal OSC 8 handling.
  const text = row.replace(/\x1b\]8;[^\x07\x1b]*(?:\x07|\x1b\\)/g, "");
  const columns = Math.min(width, tui.visibleWidth(tui.stripTerminalSequences(text).trimEnd()));
  return tui.sliceByColumn(text, 0, columns, true) + "\x1b[0m";
}

export const isBlockRow = (row: VisualRow | undefined): row is BlockRow => row !== undefined && "block" in row;

/** Rendered rows stand for the block's start; the last stands for its end, where the cursor may sit. */
function blockRows(block: EditorBlock, lines: readonly string[]): BlockRow[] {
  return lines.map((text, index) => ({
    block,
    text,
    length: 0,
    ...(index === lines.length - 1
      ? { logicalLine: block.last, startCol: block.endCol }
      : { logicalLine: block.first, startCol: 0 }),
  }));
}

function projectable(layout: VisualLayout): boolean {
  return (
    Array.isArray(layout?.rows) &&
    Array.isArray(layout.firstRows) &&
    Array.isArray(layout.lines) &&
    layout.firstRows.length === layout.lines.length
  );
}

function boundedSource(lines: readonly string[]): string | undefined {
  let length = lines.length - 1;
  for (const line of lines) if ((length += line.length) > MAX_DRAFT) return undefined;
  return lines.join("\n");
}

// Pi reuses its layout across keys. Cache the projection by native layout, cursor and repaint generation.
export class EditorProjection {
  readonly #tui: Tui;
  readonly #options: RichInputOptions;
  #parsed?: DraftDocument;
  #rendered = new Map<string, RenderedBlock>();
  #epoch = "";
  #shown?: { native: VisualLayout; line: number; col: number; width: number; repaint: number; layout: VisualLayout };

  constructor(tui: Tui, options: RichInputOptions) {
    this.#tui = tui;
    this.#options = options;
  }

  get active() {
    return this.#rendered.size > 0;
  }

  clear() {
    this.#rendered.clear();
    this.#shown = undefined;
    this.#parsed = undefined;
  }

  layout(
    native: VisualLayout,
    width: number,
    state: NativeEditor["state"],
    generation: number,
    repaint: number,
  ): VisualLayout {
    if (!projectable(native)) return native;
    const document = this.#document(native.lines);
    const epoch = `${generation}:${this.#options.epoch()}`;
    if (this.#epoch !== epoch) {
      this.#epoch = epoch;
      this.#release();
      this.#shown = undefined;
    }
    const { cursorLine: line, cursorCol: col } = state,
      shown = this.#shown;
    if (
      shown &&
      shown.native === native &&
      shown.line === line &&
      shown.col === col &&
      shown.width === width &&
      shown.repaint === repaint
    )
      return shown.layout;
    const layout = this.#project(native, width, { document, line, col });
    this.#shown = { native, line, col, width, repaint: repaint, layout };
    return layout;
  }

  #document(lines: readonly string[]): DraftDocument {
    const known = this.#parsed;
    if (known?.lines === lines) return known;
    const source = boundedSource(lines);
    if (known && source !== undefined && known.source === source) {
      known.lines = lines;
      return known;
    }
    let blocks: EditorBlock[] | undefined;
    try {
      blocks = source === undefined ? undefined : editorBlocks(source);
    } catch {
      /* Uncertain parsing stays native. */
    }
    this.#parsed = { lines, source, blocks, offsets: blocks ? lineOffsets(lines) : [] };
    this.#options.changed();
    return this.#parsed;
  }

  #project(
    native: VisualLayout,
    width: number,
    at: { document: DraftDocument; line: number; col: number },
  ): VisualLayout {
    const { blocks, offsets } = at.document;
    if (!blocks?.some((block) => block.renderable)) {
      this.#release();
      return width < 2 ? this.#narrow(native.rows, native, width) : native;
    }
    const base = offsets[at.line];
    if (base === undefined) return native;
    const offset = base + at.col,
      rendered = new Map<string, RenderedBlock>();
    const rows: VisualRow[] = [],
      firstRows: number[] = [];
    let replaced = false;
    // Only cached blocks in this document consume the next pass's pixel budget.
    for (const block of blocks) {
      if (!block.renderable) continue;
      const source = block.renderSource ?? block.source;
      for (const columns of [width, width - 1]) {
        const key = `${columns}:${source}`,
          known = this.#rendered.get(key);
        if (known) rendered.set(key, known);
      }
    }
    if (rendered.size !== this.#rendered.size)
      this.#options.retain([...rendered.values()].flatMap((block) => block.lines ?? []));
    for (const block of blocks) {
      const lines = width < 2 ? undefined : this.#blockLines(block, { width, offset }, rendered);
      const first = native.firstRows[block.first],
        start = rows.length;
      if (first === undefined) return native;
      if (lines) {
        replaced = true;
        rows.push(...blockRows(block, lines));
        for (let line = block.first; line < block.last; line++) firstRows.push(start);
        // The cursor search walks a line's rows from its first one, so a one-line block starts at its first row.
        firstRows.push(block.first === block.last ? start : rows.length - 1);
      } else {
        rows.push(...native.rows.slice(first, native.firstRows[block.last + 1]));
        for (let line = block.first; line <= block.last; line++) {
          const row = native.firstRows[line];
          if (row === undefined) return native;
          firstRows.push(start + row - first);
        }
      }
    }
    this.#keep(rendered);
    if (width < 2) return this.#narrow(rows, native, width);
    return replaced ? { ...native, rows, firstRows } : native;
  }

  /** Below two columns a row shows only the cursor or a cut preview. */
  #narrow(rows: readonly VisualRow[], native: VisualLayout, width: number): VisualLayout {
    return {
      ...native,
      rows: rows.map((row) => ({ ...row, text: this.#tui.truncateToWidth(row.text, width, "…"), narrow: true })),
    };
  }

  #blockLines(
    block: EditorBlock,
    at: { width: number; offset: number },
    rendered: Map<string, RenderedBlock>,
  ): readonly string[] | undefined {
    if (!block.renderable) return undefined;
    const source = block.renderSource ?? block.source;
    // The row the cursor may follow leaves it a column. Both forms are kept, so moving past a block renders nothing.
    const available = Math.max(1, at.width - Number(at.offset === block.end));
    if (at.offset >= block.start && at.offset < block.end) return undefined;
    const key = `${available}:${source}`,
      known = rendered.get(key);
    if (known && !known.provisional) return known.lines;
    const result = this.#renderBlock(source, available);
    rendered.set(key, result);
    return result.lines;
  }

  #keep(rendered: Map<string, RenderedBlock>): void {
    const previous = this.#rendered;
    this.#rendered = rendered;
    const same = previous.size === rendered.size && [...rendered].every(([key, block]) => previous.get(key) === block);
    if (!same) this.#options.retain([...rendered.values()].flatMap((block) => block.lines ?? []));
  }

  #release(): void {
    if (!this.#rendered.size) return;
    this.#rendered = new Map();
    this.#options.retain([]);
  }

  #renderBlock(source: string, available: number): RenderedBlock {
    const tui = this.#tui;
    try {
      const { lines, provisional } = this.#options.render(source, available);
      if (
        lines?.length &&
        lines.length <= 256 &&
        lines.every((line) => tui.visibleWidth(line) <= available && !IMAGE_ESCAPE.test(line))
      ) {
        return { lines: lines.map((line) => cleanRow(tui, line, available)), provisional };
      }
      return { lines: undefined, provisional };
    } catch {
      return { lines: undefined, provisional: false }; /* Source is always the lossless fallback. */
    }
  }
}
