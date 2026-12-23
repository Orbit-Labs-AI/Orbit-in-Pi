import { Marked, type Token } from "marked";
import { codeFence } from "../files/code-fence.ts";
import { MAX_DRAFT, isPromptDraft, parseDraft } from "../pictures/references.ts";
export { MAX_DRAFT };

export interface EditorBlock {
  first: number;
  last: number;
  start: number;
  end: number;
  /** The column of `end` in the last line. */
  endCol: number;
  source: string;
  renderSource?: string;
  renderable: boolean;
}

// Only block boundaries are needed here. The existing Pi Markdown component
// remains the renderer, including its inline LaTeX and literal-code rules.
const parser = new Marked({
  extensions: [
    {
      name: "editorMath",
      level: "block",
      start(source: string) {
        const match = /(?:^|\n) {0,3}(?:\$\$|\\\[)/.exec(source);
        if (!match) return undefined;
        return match.index + (match[0].startsWith("\n") ? 1 : 0);
      },
      tokenizer(source: string) {
        const opening = /^ {0,3}(\$\$|\\\[)/.exec(source);
        if (!opening) return;
        const close = opening[1] === "$$" ? "$$" : "\\]";
        for (
          let offset = source.indexOf(close, opening[0].length);
          offset >= 0;
          offset = source.indexOf(close, offset + close.length)
        ) {
          let slashes = 0;
          for (let p = offset - 1; p >= 0 && source[p] === "\\"; p--) slashes++;
          const tail = /^[ \t]*(?:\n|$)/.exec(source.slice(offset + close.length));
          if (slashes % 2 === 0 && tail)
            return { type: "editorMath", raw: source.slice(0, offset + close.length + tail[0].length), pending: false };
        }
        return { type: "editorMath", raw: source, pending: true };
      },
    },
  ],
});

export function lineOffsets(lines: readonly string[]): number[] {
  let offset = 0;
  return lines.map((line) => {
    const start = offset;
    offset += line.length + 1;
    return start;
  });
}

export function sourcePosition(lines: readonly string[], offset: number): { line: number; col: number } {
  for (const [line, text] of lines.entries()) {
    if (offset <= text.length || line === lines.length - 1) return { line, col: Math.min(offset, text.length) };
    offset -= text.length + 1;
  }
  return { line: 0, col: 0 };
}

/** Plain paragraphs, HTML, definitions, unfinished math and unclosed code stay source text. */
function literalToken(token: Token, raw: string, hasImage: boolean): boolean {
  const plain =
    token.type === "paragraph" &&
    (token.tokens ?? []).every((part) => part.type === "text") &&
    !/\$|\\[([]/.test(raw) &&
    !hasImage;
  return (
    plain ||
    token.type === "html" ||
    token.type === "def" ||
    (token.type === "editorMath" && Boolean(token.pending)) ||
    (token.type === "code" && codeFence(raw) === "open")
  );
}

class BlockCollector {
  readonly blocks: EditorBlock[] = [];
  readonly #source: string;
  readonly #lines: string[];
  readonly #starts: number[];
  readonly #images: number[];
  readonly #definitions: string[] = [];
  #nextLine = 0;

  constructor(source: string) {
    this.#source = source;
    this.#lines = source.split("\n");
    this.#starts = lineOffsets(this.#lines);
    this.#images = [];
    parseDraft(source, (line) => this.#images.push(line));
  }

  #addLines(first: number, last: number, literal: boolean, gap = false): void {
    if (first > last) return;
    const start = this.#starts[first]!,
      endCol = this.#lines[last]!.length,
      end = this.#starts[last]! + endCol,
      text = this.#source.slice(start, end);
    this.blocks.push({
      first,
      last,
      start,
      end,
      endCol,
      source: text,
      renderable: !literal && text.trim() !== "",
    });
    // Marked consumes definitions into its link table, not output tokens. Keep
    // those exact omitted spans as rendering context; never rebuild file URLs.
    if (gap && text.trim()) this.#definitions.push(text);
  }

  addToken(token: Token, found: number): boolean {
    const lines = this.#lines,
      starts = this.#starts;
    const raw = token.raw.replace(/\n+$/, "");
    // Tokens are in source order; never rescan earlier lines for each new block.
    const first = starts.indexOf(found, this.#nextLine);
    if (first < 0) return false;
    const end = found + raw.length;
    let last = first;
    while ((starts[last + 1] ?? Infinity) <= end) last++;
    const finalLine = lines[last],
      start = starts[last];
    if (finalLine === undefined || start === undefined || end !== start + finalLine.length) return false;
    this.#addLines(this.#nextLine, first - 1, true, true);
    if (token.type === "def") this.#definitions.push(raw);
    const hasImage = this.#images.some((line) => line >= first && line <= last);
    this.#addLines(first, last, literalToken(token, raw, hasImage));
    this.#nextLine = last + 1;
    return this.blocks.length <= 128;
  }

  finish(): EditorBlock[] | undefined {
    this.#addLines(this.#nextLine, this.#lines.length - 1, true, true);
    if (this.blocks.length > 128) return undefined;
    const context = this.#definitions.join("\n\n");
    if (context)
      for (const block of this.blocks)
        if (block.renderable) {
          block.renderSource = `${block.source}\n\n${context}`;
        }
    return this.blocks;
  }
}

export function editorBlocks(source: string): EditorBlock[] | undefined {
  if (source.length > MAX_DRAFT || !isPromptDraft(source)) return undefined;
  const collector = new BlockCollector(source);
  let offset = 0;
  for (const token of parser.lexer(source)) {
    const found = source.indexOf(token.raw, offset);
    if (found < 0) return undefined;
    offset = found + token.raw.length;
    if (token.type !== "space" && !collector.addToken(token, found)) return undefined;
  }
  return collector.finish();
}
