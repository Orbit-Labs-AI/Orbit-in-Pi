import { plainText } from "../kit/text.ts";

/** What Pi reads and draws for a tab. */
const TAB = "   ";
interface SourceLine {
  text: string;
  expanded: string;
}

/** A block of code as it is drawn. */
export interface DrawnCode {
  /** What Pi's lexer took for the block, its fence included. */
  readonly raw: string;
  readonly lines: readonly string[];
  /** Where it stands if not in the text of the message, but in one that was made of a part of it. */
  readonly within?: Converted;
}
/** A block that Pi's lexer took for HTML, and how its text was made. */
export interface Converted {
  readonly raw: string;
  readonly convert: (raw: string) => string;
}

/**
 * What stands from one letter of a drawn line of code to another, as it was written. The line in the source may have
 * more in front, such as the bar of a quote. A tab belongs to the first of its columns that is drawn.
 * Copy reads the pieces of a line from left to right. Carry the position over each break.
 */
function readLine(source: SourceLine | undefined, drawn: string): (from: number, to: number) => string {
  if (!source || source.expanded === source.text) return (from, to) => drawn.slice(from, to);
  const line = source.text;
  let end = drawn.length - source.expanded.length;
  let at = 0;
  return (from, to) => {
    let first = at;
    while (at < line.length && end < to) {
      const start = Math.max(0, end);
      end += line[at++] === "\t" ? TAB.length : 1;
      if (end <= 0 || start < from) first = at;
    }
    return line.slice(first, at);
  };
}

/**
 * The text of a message, to copy its code with the tabs it was written with. What Pi draws doesn't say where they were,
 * and equal blocks are drawn once for all their places. But the blocks stand in the source in the order of their rows.
 */
export class WrittenCode {
  readonly #lines: readonly SourceLine[];
  #next = 0;
  #within: { readonly raw: string; readonly code: WrittenCode } | undefined;

  constructor(source: string) {
    this.#lines = plainText(source)
      .split("\n")
      .map((text) => ({ text, expanded: text.replaceAll("\t", TAB) }));
  }

  /** Reads the next block of code on the screen; the result gives what was written for a part of one of its lines. */
  next(code: DrawnCode): (line: number, from: number, to: number) => string {
    const lines = this.#find(code);
    let current = -1;
    let read: ReturnType<typeof readLine>;
    return (line, from, to) => {
      if (current !== line) {
        current = line;
        read = readLine(lines?.[line], code.lines[line] ?? "");
      }
      return read(from, to);
    };
  }

  #find({ lines, raw, within }: DrawnCode): readonly SourceLine[] | undefined {
    if (!within) {
      const source = raw.split("\n");
      const fence = /^ {0,3}(?:`{3}|~{3})/.test(raw) ? 1 : 0;
      return this.#take(source.slice(0, fence + lines.length))?.slice(fence);
    }
    const found = this.#within?.raw === within.raw ? this.#within.code.#find({ lines, raw }) : undefined;
    if (found) return found;
    const drawn = within.raw.split("\n");
    const block = this.#take(drawn)?.map((line, at) => readLine(line, drawn[at]!)(0, drawn[at]!.length));
    if (!block) return undefined;
    this.#within = { raw: within.raw, code: new WrittenCode(within.convert(block.join("\n"))) };
    return this.#within.code.#find({ lines, raw });
  }

  /** The next lines of the source that are drawn like these, whatever stands before each of them. */
  #take(lines: readonly string[]): readonly SourceLine[] | undefined {
    for (let at = this.#next; at + lines.length <= this.#lines.length; at++)
      if (lines.every((line, index) => this.#lines[at + index]!.expanded.endsWith(line))) {
        this.#next = at + lines.length;
        return this.#lines.slice(at, this.#next);
      }
    return undefined;
  }
}
