import { scriptGlyphs } from "./script-glyphs.ts";
export interface TextMathLayout {
  lines: string[];
  width: number;
  /** Zero-based row of the mathematical baseline (the bar in a fraction). */
  baseline: number;
}

type Role = "atom" | "binary" | "unary" | "open" | "close" | "punct" | "space" | "operator" | "fraction";
export type Box = TextMathLayout & {
  left: Role;
  right: Role;
  /** Only simple mathematical tokens, never text, spacing, or nested scripts. */
  flat?: string;
  fence?: string;
  limits?: boolean;
  application?: boolean;
  functionName?: string;
};

const MAX_WIDTH = 256;
const MAX_HEIGHT = 64;
const MAX_AREA = 8192;
const MAX_WORK = 131_072;
const LARGE_OPERATORS = new Set(Array.from("∑∏∐⋃⋂⨆⨄⋁⋀∫∬∭∮∯∰⨌"));
const OPEN = new Set(Array.from("([{⟨⌊⌈"));
const CLOSE = new Set(Array.from(")]}⟩⌋⌉"));
export const URL_TEXT = /(?:[a-z][a-z\d+.-]*:\/\/|(?:mailto|tel|data|javascript|vbscript|file):|www\.)/iu;
const URI_TEXT = /[a-z][a-z\d+.-]*:\S/iu;
// Terminal controls, bidi/zero-width formatting, isolated surrogates and private glyphs.
const UNSAFE = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}]/u;

export function fail(): never {
  throw new Error("Unsupported text math");
}

const SIGNS = new Set(["+", "−", "±", "∓"]);
/** A sign is unary at the start of a row or after these roles. */
const UNARY_AFTER = new Set<Role>(["binary", "open", "unary"]);
const FENCES: Readonly<Record<string, [string, string, string, string?]>> = {
  "(": ["⎛", "⎜", "⎝"],
  ")": ["⎞", "⎟", "⎠"],
  "[": ["⎡", "⎢", "⎣"],
  "]": ["⎤", "⎥", "⎦"],
  "{": ["⎧", "⎪", "⎩", "⎨"],
  "}": ["⎫", "⎪", "⎭", "⎬"],
  "|": ["│", "│", "│"],
  "∣": ["│", "│", "│"],
  "‖": ["║", "║", "║"],
  "∥": ["║", "║", "║"],
  "⌊": ["│", "│", "⌊"],
  "⌋": ["│", "│", "⌋"],
  "⌈": ["⌈", "│", "│"],
  "⌉": ["⌉", "│", "│"],
};
function rowExtent(boxes: Box[]): { baseline: number; height: number } {
  const ordinary = boxes.filter((box) => !box.fence);
  const baseline = Math.max(0, ...ordinary.map((box) => box.baseline));
  let height = baseline + 1 + Math.max(0, ...ordinary.map((box) => box.lines.length - box.baseline - 1));
  if (height > 1 && boxes.some((box) => box.fence === "{" || box.fence === "}")) height = Math.max(3, height);
  return { baseline, height };
}

/** TeX-like spacing around binary operators, operators and fractions, and after punctuation;
 * never beside spaces, after openers, or before closers and punctuation. */
function needsGap(previous: Role | undefined, left: Role): boolean {
  const noGap = previous === "space" || left === "space" || previous === "open" || left === "close" || left === "punct";
  return (
    !noGap &&
    (previous === "binary" ||
      left === "binary" ||
      previous === "operator" ||
      (previous !== undefined && (left === "operator" || left === "fraction")) ||
      previous === "fraction" ||
      previous === "punct")
  );
}

function rowFunctionName(boxes: Box[]): string | undefined {
  if (boxes.length === 1) return boxes[0]?.functionName;
  if (boxes.length === 2 && boxes[1]?.application && /^[\p{L}]+$/u.test(boxes[0]?.flat ?? "")) return boxes[0]?.flat;
  return undefined;
}

function rowLimits(boxes: Box[]): boolean | undefined {
  return boxes.length === 1
    ? boxes[0]?.limits
    : boxes.length === 2 && boxes[0]?.flat !== undefined && boxes[1]?.limits === true;
}

function tokenRole(tag: string, value: string, limits: boolean): Role {
  if (/^ +$/u.test(value)) return "space";
  if (tag !== "mo") return "atom";
  if (OPEN.has(value)) return "open";
  if (CLOSE.has(value)) return "close";
  if (limits) return "operator";
  if (value === "," || value === ";") return "punct";
  return /^(?:!|′|″|‴|\||∣|∥|‖)$/u.test(value) ? "atom" : "binary";
}

function scriptText(box: Box | undefined, position: "sub" | "sup"): string | undefined {
  if (!box) return "";
  if (box.flat === undefined || box.lines.length !== 1) return undefined;
  return scriptGlyphs(box.flat, position, true);
}

function inlineBase(base: Box): boolean {
  return base.lines.length === 1 && !base.limits && Boolean(base.flat) && /^[\p{L}\p{N}]+$/u.test(base.flat ?? "");
}

export class MathLayout {
  private work = 0;
  private readonly visibleWidth: (text: string) => number;
  constructor(visibleWidth: (text: string) => number) {
    this.visibleWidth = visibleWidth;
    // All drawing primitives must occupy exactly one cell on this host.
    for (const char of " ─┌│√⎛⎜⎝⎞⎟⎠⎡⎢⎣⎤⎥⎦⎧⎪⎨⎩⎫⎬⎭║⌊⌋⌈⌉") {
      if (visibleWidth(char) !== 1) fail();
    }
  }

  private measure(value: string): number {
    if (UNSAFE.test(value) || /\p{M}/u.test(value) || URL_TEXT.test(value) || URI_TEXT.test(value)) fail();
    const width = this.visibleWidth(value);
    if (!Number.isSafeInteger(width) || width < 0 || width > MAX_WIDTH || (value && width === 0)) fail();
    return width;
  }

  private dimensions(width: number, height: number): void {
    if (width > MAX_WIDTH || height > MAX_HEIGHT || width * height > MAX_AREA) fail();
  }

  private box(lines: string[], baseline: number, meta: Partial<Box> = {}): Box {
    const widths = lines.map((line) => this.measure(line));
    const width = Math.max(0, ...widths);
    this.dimensions(width, lines.length);
    this.work += Math.max(1, width) * lines.length;
    if (this.work > MAX_WORK || !lines.length || baseline < 0 || baseline >= lines.length) fail();
    const padded = lines.map((line, i) => {
      const gap = width - widths[i]!;
      if (!gap) return line;
      const padded = line + " ".repeat(gap);
      if (this.measure(padded) !== width) fail();
      return padded;
    });
    return { left: "atom", right: "atom", ...meta, width, baseline, lines: padded };
  }

  protected literal(value: string, meta: Partial<Box> = {}): Box {
    return this.box([value], 0, meta);
  }

  private pad(box: Box, width: number, align = "center"): Box {
    const remaining = width - box.width;
    if (remaining < 0) fail();
    let left: number;
    if (align === "left") left = 0;
    else if (align === "right") left = remaining;
    else left = Math.floor(remaining / 2);
    const result = this.box(
      box.lines.map((line) => " ".repeat(left) + line + " ".repeat(remaining - left)),
      box.baseline,
      box,
    );
    if (result.width !== width) fail();
    return result;
  }

  private horizontal(boxes: Box[]): Box {
    if (!boxes.length) return this.literal("", { flat: "" });
    const baseline = Math.max(...boxes.map((box) => box.baseline));
    const height = baseline + 1 + Math.max(...boxes.map((box) => box.lines.length - box.baseline - 1));
    const width = boxes.reduce((sum, box) => sum + box.width, 0);
    this.dimensions(width, height);
    const result = this.box(
      Array.from({ length: height }, (_, y) =>
        boxes.map((box) => box.lines[y - baseline + box.baseline] ?? " ".repeat(box.width)).join(""),
      ),
      baseline,
    );
    // Adjacent Unicode runs must not fuse into a different-width grapheme and
    // shift a stem, script or cell. Fall back instead of guessing at geometry.
    if (result.width !== width) fail();
    return result;
  }

  private stretch(box: Box, height: number, baseline: number): Box {
    if (height === 1) return box;
    const form = box.fence ? FENCES[box.fence] : undefined;
    if (!form) fail(); // No misleading straight-sided approximation of angle brackets.
    const middle = Math.floor(height / 2);
    const lines = Array.from({ length: height }, (_, y) => {
      if (y === 0) return form[0];
      if (y === height - 1) return form[2];
      if (form[3] && y === middle) return form[3];
      return form[1];
    });
    return this.box(lines, baseline, { left: box.left, right: box.right });
  }

  private spaced(boxes: Box[], height: number, baseline: number): Box[] {
    const parts: Box[] = [];
    let previous: Role | undefined;
    for (const [index, item] of boxes.entries()) {
      let box = item;
      // A function name (including a scripted one) is followed by MathML's
      // invisible application token. Keep coefficients distinct from its name.
      if (boxes[index + 1]?.application) box = { ...box, left: "operator", right: "operator" };
      if (box.fence) box = this.stretch(box, height, baseline);
      if (box.flat !== undefined && SIGNS.has(box.flat) && (!previous || UNARY_AFTER.has(previous))) {
        box = { ...box, left: "unary", right: "unary" };
      }
      if (needsGap(previous, box.left)) parts.push(this.literal(" ", { left: "space", right: "space" }));
      parts.push(box);
      previous = box.right;
    }
    return parts;
  }

  protected row(input: Box[]): Box {
    const boxes = input.filter((box) => box.width || box.lines.length > 1);
    if (!boxes.length) return this.literal("", { flat: "" });
    const { baseline, height } = rowExtent(boxes);
    const flat = boxes.every((box) => box.flat !== undefined) ? boxes.map((box) => box.flat).join("") : undefined;
    const parts = this.spaced(boxes, height, baseline);
    const result = this.horizontal(parts);
    const first = parts[0] ?? fail(),
      last = parts.at(-1) ?? fail();
    return {
      ...result,
      flat,
      left: first.left,
      right: last.right,
      functionName: rowFunctionName(boxes),
      limits: rowLimits(boxes),
    };
  }

  protected symbol(tag: string, value: string, fence: string | undefined): Box {
    const limits = tag === "mo" && LARGE_OPERATORS.has(value);
    const role = tokenRole(tag, value, limits);
    return this.literal(value, {
      flat: tag === "mtext" ? undefined : value,
      left: role,
      right: role,
      fence,
      limits,
    });
  }

  protected fraction(top: Box, bottom: Box, rule: boolean): Box {
    if (!top.width || !bottom.width) fail();
    const width = Math.max(top.width, bottom.width) + 2;
    this.dimensions(width, top.lines.length + bottom.lines.length + 1);
    return this.box(
      [...this.pad(top, width).lines, (rule ? "─" : " ").repeat(width), ...this.pad(bottom, width).lines],
      top.lines.length,
      { left: "fraction", right: "fraction" },
    );
  }

  protected radical(body: Box, index?: Box): Box {
    if (!body.width || (index && !index.width)) fail();
    const indexWidth = index?.width ?? 0;
    const head = index?.lines.length ?? 1;
    const width = indexWidth + 1 + body.width;
    this.dimensions(width, head + body.lines.length);
    const lines = Array.from(
      { length: head },
      (_, y) => (index?.lines[y] ?? "") + (y === head - 1 ? "┌" + "─".repeat(body.width) : " ".repeat(1 + body.width)),
    );
    lines.push(
      ...body.lines.map((line, y) => " ".repeat(indexWidth) + (y === body.lines.length - 1 ? "√" : "│") + line),
    );
    return this.box(lines, head + body.baseline);
  }

  protected script(input: Box, sub?: Box, sup?: Box): Box {
    if (!input.width || (sub && !sub.width) || (sup && !sup.width)) fail();
    const lower = scriptText(sub, "sub");
    const upper = scriptText(sup, "sup");
    const unicode = lower !== undefined && upper !== undefined;
    let base = input;
    if (base.functionName) {
      if (unicode)
        return this.literal(base.functionName + lower + upper, { left: "operator", right: "operator", limits: true });
      base = this.literal(base.functionName, { left: "operator", right: "operator", limits: true });
    }
    if (unicode && inlineBase(base))
      return this.literal(base.lines[0]! + lower + upper, { left: base.left, right: base.right });
    return this.stackedScript(base, sub, sup);
  }

  private stackedScript(base: Box, sub?: Box, sup?: Box): Box {
    const side = Math.max(sub?.width ?? 0, sup?.width ?? 0);
    const above = sup?.lines.length ?? 0;
    this.dimensions(base.width + side, above + base.lines.length + (sub?.lines.length ?? 0));
    const lines = [
      ...(sup ? this.pad(sup, side, "left").lines.map((line) => " ".repeat(base.width) + line) : []),
      ...base.lines.map((line) => line + " ".repeat(side)),
      ...(sub ? this.pad(sub, side, "left").lines.map((line) => " ".repeat(base.width) + line) : []),
    ];
    return this.box(lines, above + base.baseline, { left: base.left, right: base.right, limits: base.limits });
  }

  protected limits(base: Box, below?: Box, above?: Box): Box {
    if (!base.limits || !base.width || (below && !below.width) || (above && !above.width)) fail();
    const width = Math.max(base.width, below?.width ?? 0, above?.width ?? 0);
    const top = above ? this.pad(above, width).lines : [];
    return this.box(
      [...top, ...this.pad(base, width).lines, ...(below ? this.pad(below, width).lines : [])],
      top.length + base.baseline,
      { left: "operator", right: "operator", limits: true },
    );
  }

  protected tableBox(cells: Box[][], spacing: { aligns: string[]; gaps: number[]; rowGaps: number[] }): Box {
    const { aligns, gaps, rowGaps } = spacing;
    const widths = (cells[0] ?? fail()).map((_, col) => Math.max(...cells.map((row) => row[col]!.width)));
    const width = widths.reduce((sum, value) => sum + value, 0) + gaps.reduce((sum, value) => sum + value, 0);
    const lines: string[] = [];
    for (const [r, row] of cells.entries()) {
      const parts = row.flatMap((cell, c) =>
        c === 0
          ? [this.pad(cell, widths[c]!, aligns[c])]
          : [this.literal(" ".repeat(gaps[c - 1]!)), this.pad(cell, widths[c]!, aligns[c])],
      );
      lines.push(...this.horizontal(parts).lines);
      if (r < cells.length - 1) lines.push(...Array.from({ length: rowGaps[r]! }, () => " ".repeat(width)));
      this.dimensions(width, lines.length);
    }
    return this.box(lines, Math.floor(lines.length / 2));
  }
}
