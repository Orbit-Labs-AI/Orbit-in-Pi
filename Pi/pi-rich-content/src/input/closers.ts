import { LITERAL } from "./block.ts";
import type { Document } from "./document.ts";
import { endOf, type Point } from "./inline.ts";

const PAIRS: Readonly<Record<string, string>> = { "(": ")", "[": "]", "{": "}", "`": "`" };
/** What ends code or a formula that is still being written. */
const ENDS = ["`", "$", "$$", "\\)", "\\]"];
/** LaTeX commands that Tab completes, and how many arguments they take. */
const COMMANDS: readonly (readonly [string, number])[] = [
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

export const opens = (character: string): boolean => Object.hasOwn(PAIRS, character);

/** Whether a place lies in code or in a formula: the line is read as if either ended there. */
function contextAt(document: Document, { col, line }: Point): "code" | "math" | undefined {
  const { block, content = 0 } = document.lines[line] ?? {};
  if (block?.kind === "math") return "math";
  if (!block || block.kind === "plain" || LITERAL.has(block.kind)) return "code";
  const before = document.text[line]?.slice(content, col) ?? "";
  for (const end of ENDS) {
    const kind = endOf(before + end);
    if (kind) return kind;
  }
  return undefined;
}

/** The signs that would close what is open at the end of a line. */
export function closingSigns(document: Document, line: number): string {
  const text = document.text[line] ?? "";
  const stack: { readonly key: string; readonly at: number }[] = [];
  for (let at = 0; at < text.length; at++) {
    const key = text.charAt(at);
    const last = stack.at(-1);
    if (last?.key === "`") {
      if (key === "`") stack.pop();
    } else if (key === "\\") at++;
    else if (last && PAIRS[last.key] === key) stack.pop();
    else if (opens(key)) stack.push({ key, at });
    else if (")]}".includes(key)) stack.length = 0;
  }
  const [open] = stack;
  if (!open || stack.length > 32) return "";
  const context = contextAt(document, { line, col: open.at + Number(open.key !== "`") });
  if (context === "code" || (!context && open.at && !/[\s([{]/.test(text.charAt(open.at - 1)))) return "";
  return stack
    .reverse()
    .map(({ key }) => (context && key === "`" ? "" : PAIRS[key]))
    .join("");
}

/** The rest of the LaTeX command before the cursor if it can be only one, and braces for what it takes. */
export function completion(document: Document, { col, line }: Point): { rest: string; braces: string } | undefined {
  const text = document.text[line] ?? "";
  const [whole, slashes = "", typed = ""] = /(\\+)([A-Za-z]{1,32})$/.exec(text.slice(0, col)) ?? [];
  if (!whole || slashes.length % 2 === 0 || /[A-Za-z{[]/.test(text.charAt(col))) return undefined;
  const [candidate, other] = COMMANDS.filter(([name]) => name.startsWith(typed));
  if (!candidate || other || contextAt(document, { line, col }) !== "math") return undefined;
  const [name, args] = candidate;
  return name === typed && !args ? undefined : { rest: name.slice(typed.length), braces: "{}".repeat(args) };
}
