import type { Token } from "./layout.ts";
import type { Frame, NativeMarkdown } from "./render-frame.ts";

/** Environments LaTeX numbers: each of their lines, or all of them together. */
const EACH_LINE = /^(?:align|gather|alignat|flalign|xalignat|eqnarray)$/u;
const ALTOGETHER = /^(?:equation|multline)$/u;
const NUMBERED = /\\begin\s*\{(?:equation|align|gather|alignat|flalign|xalignat|eqnarray|multline)\}/u;
/** What decides about numbers. A % begins a comment, unless it is a \%. */
const PARTS =
  /%.*|\\begin\s*\{([^{}]*)\}|\\(end|left|right|cr|newline|nonumber|notag|tag|intertext|begingroup|endgroup)(?![a-zA-Z@])|\\[^a-zA-Z]|[{}]/gu;

/**
 * How many numbers KaTeX gives the lines of a formula. It loads in a worker only, and the numbers are needed before
 * that answers; a test holds the two together.
 */
export function equationsIn(source: string): number {
  if (!NUMBERED.test(source)) return 0;
  let count = 0;
  /** Groups and environments that are open. Those with numbers know whether the current line, or all, get one. */
  const open: { lines?: boolean; numbered?: boolean }[] = [];
  for (const [part, environment, command] of source.matchAll(PARTS)) {
    const inner = open.at(-1);
    if (environment !== undefined) {
      const lines = EACH_LINE.test(environment);
      open.push({ lines, numbered: lines || ALTOGETHER.test(environment) || undefined });
    } else if (part === "{" || command === "left" || command === "begingroup") open.push({});
    else if (part === "}" || command === "right" || command === "endgroup") open.pop();
    else if (command === "end") count += Number(open.pop()?.numbered ?? 0);
    else if (part === "\\\\" || command === "cr" || command === "newline") {
      if (!inner?.lines) continue;
      count += Number(inner.numbered);
      inner.numbered = true;
    } else if (command) {
      const line = open.findLast(({ numbered }) => numbered !== undefined);
      // A text between the lines stands on one of its own, without a number, and the next one begins behind it.
      if (line) line.numbered = command === "intertext" && line === inner && line.lines;
    }
  }
  return count;
}

function* within(token: Token): Generator<Token> {
  yield token;
  const cells = [token.header ?? [], ...(token.rows ?? [])].flat();
  for (const { tokens } of [token, ...(token.items ?? []), ...cells])
    for (const child of tokens ?? []) yield* within(child);
}

const isFormula = ({ type, lang }: Token): boolean =>
  type === "latex" || type === "latexBlock" || (type === "code" && lang?.trim().toLowerCase() === "math");

/**
 * Finds the number for the first line of every formula in a block. They count on through an answer, but Pi draws
 * blocks with the same source once for all their places and keeps them while the answer grows. A block with numbers is
 * drawn for each place anew.
 */
export function numberEquations(component: NativeMarkdown, frame: Frame, block: Token): void {
  if (!NUMBERED.test(block.raw)) return;
  const before = frame.equations;
  for (const token of within(block)) {
    const count = isFormula(token) ? equationsIn(token.text ?? "") : 0;
    if (count) frame.numbers.set(token, frame.equations + 1);
    frame.equations += count;
  }
  const drawn = component.blocks?.deref();
  // The formulas of an HTML block count in a Markdown component of their own.
  if ((frame.equations === before && block.type !== "html") || !(drawn instanceof Map)) return;
  // Pi records this block next, right after it is drawn.
  drawn.set = () => {
    delete (drawn as Partial<typeof drawn>).set;
    return drawn;
  };
}
