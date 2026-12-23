import { MAX_DRAFT } from "../pictures/references.ts";
import { ContextScanner } from "./editor-context.ts";

/** A single native undo transaction. All positions are UTF-16 source offsets. */
export interface EditPlan {
  start: number;
  end: number;
  insert: string;
  cursor: number;
}

export const applyEdit = (source: string, { start, end, insert }: EditPlan): string =>
  source.slice(0, start) + insert + source.slice(end);

const commands: ReadonlyArray<readonly [string, number]> = [
  ["frac", 2],
  ["sqrt", 1],
  ...(
    "alpha beta gamma delta epsilon varepsilon zeta eta theta vartheta iota kappa lambda " +
    "mu nu xi omicron pi varpi rho varrho sigma varsigma tau upsilon phi varphi chi psi omega " +
    "Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega"
  )
    .split(" ")
    .map((name) => [name, 0] as const),
];

function escaped(source: string, offset: number): boolean {
  let count = 0;
  while (offset > 0 && source[--offset] === "\\") count++;
  return count % 2 === 1;
}

const PAIRS: Readonly<Record<string, string>> = { "(": ")", "[": "]", "{": "}", "`": "`" };
const OWN_LINE = /^(?:\s|(?:[-+*]|\d{1,9}[.)]|#{1,6})[ \t]|-{3}|\*{3}|_{3}|`{3}|~{3})/;
const PARTIAL = /^(?:[-*_\x60]{1,2}|\+|\d{1,9}[.)]?|#{1,6}|~{1,2})$/;

function accepts(source: string, cursor: number): boolean {
  return (
    source.length <= MAX_DRAFT &&
    cursor === source.length &&
    !/^\s*(?:\/|!(?!\[))/.test(source) &&
    !/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\ud800-\udfff]/u.test(source)
  );
}

/** A visual suffix of the current line only. The editor never owns its characters. */
function closing(source: string): string {
  const stack: { key: string; at: number }[] = [];
  for (let i = source.lastIndexOf("\n") + 1; i < source.length; i++) {
    const key = source.charAt(i),
      last = stack.at(-1);
    if (last?.key === "`") {
      if (key === "`") stack.pop();
      continue;
    }
    if (key === "\\") {
      i++;
      continue;
    }
    if (last && PAIRS[last.key] === key) stack.pop();
    else if (Object.hasOwn(PAIRS, key)) stack.push({ key, at: i });
    else if (")]}".includes(key)) stack.length = 0;
  }
  const open = stack[0];
  if (!open || stack.length > 32 || !accepts(source, source.length)) return "";
  const { literal, math } = new ContextScanner().at(source, open.at, false);
  if (literal || (!math && open.at && !/[\s([{]/.test(source.charAt(open.at - 1)))) return "";
  return stack
    .reverse()
    .map(({ key }) => (math && key === "`" ? "" : PAIRS[key]))
    .join("");
}

function complete(source: string, cursor: number): EditPlan | undefined {
  const match = /\\([A-Za-z]{1,32})$/.exec(source.slice(0, cursor));
  if (!match || escaped(source, match.index) || /[A-Za-z{[]/.test(source[cursor] ?? "")) return;
  const { math, literal } = new ContextScanner().at(source, cursor, false);
  if (!math || literal) return;
  const [candidate, other] = commands.filter(([name]) => name.startsWith(match[0].slice(1)));
  if (!candidate || other) return;
  const [name, args] = candidate,
    insert = "\\" + name + "{}".repeat(args);
  if (insert === match[0]) return;
  return { start: match.index, end: cursor, insert, cursor: match.index + name.length + (args ? 2 : 1) };
}

export class MarkdownAssist {
  #prefix = "";
  #prefixStart = 0;
  #arguments = "";
  #pair = false;

  wants(key: string) {
    return this.active || this.#arguments !== "" || key === "newline" || key === "tab" || Object.hasOwn(PAIRS, key);
  }
  get active() {
    return this.#pair || !!this.#prefix;
  }

  clear(): void {
    this.#prefix = this.#arguments = "";
    this.#pair = false;
  }

  hint(source: string): { text: string; before: boolean } | undefined {
    if (this.#prefix && source.length === this.#prefixStart && source.endsWith("\n"))
      return { text: this.#prefix, before: true };
    if (!this.#pair) return;
    const text = closing(source);
    if (text) return { text, before: false };
    this.#pair = false;
  }

  plan(
    source: string,
    cursor: number,
    key: string,
    width = 80,
    widthOf = (s: string) => s.length,
  ): EditPlan | undefined {
    const insert = (text: string, start = cursor, end = cursor): EditPlan => ({
      start,
      end,
      insert: text,
      cursor: start + text.length,
    });
    if (this.#arguments && source.endsWith(this.#arguments) && cursor === source.length - this.#arguments.length) {
      if (key === "backspace" && source[cursor - 1] === "{") {
        const end = cursor + this.#arguments.length;
        this.clear();
        return insert("", cursor - 1, end);
      }
      if (key === this.#arguments[0]) {
        this.#arguments = this.#arguments.slice(1);
        return { ...insert(""), cursor: cursor + 1 };
      }
      return;
    }
    this.#arguments = "";
    if (key === "tab") {
      this.clear();
      if (!accepts(source, source.length)) return;
      const plan = complete(source, cursor);
      if (plan && cursor === source.length) this.#arguments = plan.insert.slice(plan.cursor - plan.start);
      return plan;
    }
    if (!accepts(source, cursor)) {
      this.clear();
      return;
    }
    const start = source.lastIndexOf("\n") + 1;
    const line = source.slice(start);
    if (this.#prefix && (this.#prefixStart !== start || widthOf(this.#prefix) >= width)) this.#prefix = "";
    if (key === "newline") {
      this.clear();
      const { literal, continuation } = new ContextScanner().at(source, cursor, true);
      if (!literal && continuation && widthOf(continuation.slice(1)) < width) {
        this.#prefix = continuation.slice(1);
        this.#prefixStart = cursor + 1;
      }
      return;
    }
    if (key === "right" || key === "end") {
      const suffix = this.#pair ? closing(source) : "";
      if (suffix && widthOf(line) + suffix.length <= width) return insert(key === "right" ? suffix.charAt(0) : suffix);
      this.clear();
      return;
    }
    if (key === "backspace") {
      if (this.#prefix && !line) {
        this.clear();
        return insert("");
      }
      return;
    }
    if (Object.hasOwn(PAIRS, key)) this.#pair = true;
    if (!this.#prefix) return;
    const typed = line + key;
    if (PARTIAL.test(typed)) return;
    const prefix = this.#prefix;
    this.#prefix = "";
    if (OWN_LINE.test(typed) || (prefix.includes(">") && typed.startsWith(">"))) return;
    return insert(prefix + typed, cursor - line.length);
  }
}
