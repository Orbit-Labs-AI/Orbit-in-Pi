type MathDelimiter = "$" | "$$" | "\\(" | "\\[";
type Context = { literal: boolean; math: boolean; continuation?: string };
type Line = {
  start: number;
  text: string;
  prefix: string;
  lastQuote: number;
  marker?: string;
  digits?: string;
  punctuation?: string;
  spacing?: string;
  task?: string;
  content: number;
};

const RAW_TAG_CLOSE = {
  pre: /<\/pre\s*>/i,
  code: /<\/code\s*>/i,
  script: /<\/script\s*>/i,
  style: /<\/style\s*>/i,
  textarea: /<\/textarea\s*>/i,
} as const;
type RawTag = keyof typeof RAW_TAG_CLOSE;

function isRawTag(value: string): value is RawTag {
  return Object.hasOwn(RAW_TAG_CLOSE, value);
}

function parseLine(text: string, start: number): Line {
  let position = 0,
    lastQuote = -1;
  // Preserve the spelling of indentation and every blockquote level.
  for (; position < text.length;) {
    for (; text[position] === " " || text[position] === "\t"; position++) {
      /* skip leading indent */
    }
    if (text[position] !== ">") break;
    lastQuote = position++;
    if (text[position] === " " || text[position] === "\t") position++;
  }
  const prefix = text.slice(0, position);
  const match = /^([-+*]|(\d+)([.)]))([ \t]+)/.exec(text.slice(position));
  let task: string | undefined;
  if (match) {
    position += match[0].length;
    const checkbox = /^\[[ xX]\]([ \t]+|$)/.exec(text.slice(position));
    if (checkbox) {
      task = "[ ]" + checkbox[1];
      position += checkbox[0].length;
    }
  }
  return {
    start,
    text,
    prefix,
    lastQuote,
    marker: match?.[1],
    digits: match?.[2],
    punctuation: match?.[3],
    spacing: match?.[4],
    task,
    content: position,
  };
}

/** Where a formula can open: a `$` inside a word is a price, a variable or code. */
function leftBoundary(source: string, cursor: number): boolean {
  return cursor === 0 || /[\s([{>,:;!?]/.test(source.charAt(cursor - 1));
}

function rule(text: string): boolean {
  return /^(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(text.trim());
}

function runEnd(text: string, index: number, stop: number, character: string): number {
  let end = index + 1;
  while (end < stop && text[end] === character) end++;
  return end;
}

function closesFence(match: RegExpExecArray | null, fence: { character: string; length: number }): boolean {
  return (
    match?.[1]?.charAt(0) === fence.character && match[1].length >= fence.length && /^[ \t]*$/.test(match[2] ?? "")
  );
}

/** A bounded lexical guard, deliberately not a full Markdown/TeX parser. Scans
 * line by line, tracking open fences, raw HTML blocks, code spans and math. */
export class ContextScanner {
  #fence: { character: string; length: number } | undefined;
  #ticks = 0;
  #math: MathDelimiter | undefined;
  #display = false;
  #content = 0;
  #rawTag: RawTag | undefined;

  at(source: string, cursor: number, newline: boolean): Context {
    for (let start = 0; start <= cursor;) {
      const next = source.indexOf("\n", start);
      const end = next < 0 ? source.length : next;
      const line = parseLine(source.slice(start, end), start);
      const current = cursor <= end;
      const literal = this.#literal(line);
      this.#content = line.content;
      if (!literal) this.#scan(line.text, current ? cursor - start : line.text.length);
      if (current)
        return {
          literal: literal || this.#ticks > 0,
          math: this.#math !== undefined,
          continuation: newline && !this.#display ? continuation(line, cursor) : undefined,
        };
      // Only a display formula that starts a line survives the line break in Pi.
      if (!this.#display) this.#math = undefined;
      start = end + 1;
    }
    return { literal: true, math: false };
  }

  #literal(line: Line): boolean {
    const body = line.text.slice(line.content);
    const fenceMatch = /^(`{3,}|~{3,})(.*)$/.exec(body);
    if (this.#rawTag) {
      if (RAW_TAG_CLOSE[this.#rawTag].test(line.text)) this.#rawTag = undefined;
      return true;
    }
    if (this.#fence) {
      if (closesFence(fenceMatch, this.#fence)) this.#fence = undefined;
      return true;
    }
    if (this.#ticks || this.#math) return false;
    if (fenceMatch?.[1]) {
      // Even a malformed fence header remains literal rather than inviting edits.
      this.#fence = { character: fenceMatch[1].charAt(0), length: fenceMatch[1].length };
      return true;
    }
    const matchedTag = /<(pre|code|script|style|textarea)\b/i.exec(body)?.[1]?.toLowerCase();
    if (matchedTag && isRawTag(matchedTag)) {
      this.#rawTag = RAW_TAG_CLOSE[matchedTag].test(body) ? undefined : matchedTag;
      return true;
    }
    return line.lastQuote < 0 && !line.marker && /^(?: {4}|\t)/.test(line.text);
  }

  #scan(text: string, stop: number): void {
    for (let index = 0; index < stop;) index = this.#step(text, index, stop);
  }

  #step(text: string, index: number, stop: number): number {
    const character = text[index];
    if (this.#ticks) return this.#inCode(text, index, stop);
    if (character === "\\") {
      this.#escape(text.slice(index, index + 2), index);
      return index + 2; // Other backslash escapes are never delimiter candidates.
    }
    if (character === "`" && !this.#math) {
      const end = runEnd(text, index, stop, "`");
      this.#ticks = end - index;
      return end;
    }
    return character === "$" ? this.#dollars(text, index, stop) : index + 1;
  }

  #inCode(text: string, index: number, stop: number): number {
    if (text[index] !== "`") return index + 1;
    const end = runEnd(text, index, stop, "`");
    if (end - index === this.#ticks) this.#ticks = 0;
    return end;
  }

  #open(math: MathDelimiter, index: number): void {
    this.#math = math;
    this.#display = index === this.#content && (math === "$$" || math === "\\[");
  }

  #close(): void {
    this.#math = undefined;
    this.#display = false;
  }

  #escape(token: string, index: number): void {
    const math = this.#math;
    if ((math === "\\(" && token === "\\)") || (math === "\\[" && token === "\\]")) this.#close();
    else if (!math && (token === "\\(" || token === "\\[")) this.#open(token, index);
  }

  #dollars(text: string, index: number, stop: number): number {
    const end = runEnd(text, index, stop, "$");
    const length = end - index,
      math = this.#math;
    if (math === "$" && length === 1 && !/\s/.test(text[index - 1] ?? "")) this.#close();
    else if (math === "$$" && length === 2) this.#close();
    else if (!math && length === 2) this.#open("$$", index);
    else if (!math && length === 1 && leftBoundary(text, index) && !/[\s\p{N}$]/u.test(text[index + 1] ?? ""))
      this.#open("$", index);
    return end;
  }
}

/** Decimal numbering is exact only within JS's safe integer range. */
function exactNumber(digits: string | undefined): boolean {
  return digits === undefined || (digits.length <= 16 && Number.isSafeInteger(Number(digits)));
}

function nextMarker(line: Line, marker: string): string | undefined {
  if (line.digits === undefined) return marker;
  const number = Number(line.digits) + 1;
  return Number.isSafeInteger(number) ? String(number).padStart(line.digits.length, "0") + line.punctuation : undefined;
}

function continuation(line: Line, cursor: number): string | undefined {
  if (rule(line.text.slice(line.prefix.length)) || !line.text.slice(line.content).trim()) return undefined;
  if (line.marker === undefined)
    return line.lastQuote >= 0 && cursor > line.start + line.lastQuote ? "\n" + line.prefix : undefined;
  const next = exactNumber(line.digits) ? nextMarker(line, line.marker) : undefined;
  if (next === undefined || cursor < line.start + line.content) return undefined;
  return "\n" + line.prefix + next + line.spacing + (line.task ?? "");
}
