import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const file = fileURLToPath(import.meta.resolve("katex"));
/** The installed KaTeX with the tables it keeps to itself: what they name is what it can render. */
const tables = "\nexport { _functions as functions, _macros as macros, _environments as environments, symbols };";
const katex = await import("data:text/javascript," + encodeURIComponent(readFileSync(file, "utf8") + tables));

export const options = { displayMode: true, throwOnError: true, strict: false, trust: true };

function accepts(tex) {
  try {
    katex.renderToString(tex, options);
    return true;
  } catch {
    return false;
  }
}

/** The forms a command can take, N being its name. KaTeX tells which one holds for it. */
const FORMS =
  "a N b|a N{b}{c}|N{b}{c}{d}|N{b}{c}{d}{e}|N(|aN{1em}b|N{1em}{1em}|N{1em}{b}|N{red}{b}|N{red}{blue}{b}|N{(}{)}{1pt}{1}{b}{c}|" +
  "N{https://example.com}{b}|N{https://example.com}|N{a=1}{b}|\\text{a N b}|\\text{N{b}}|N\\foo{b}\\foo|N\\foo=b\\foo|N{\\foo}{b}\\foo";
/** Commands that need another one around them. */
const TOGETHER = {
  "\\left": "\\left(x\\right)",
  "\\right": "\\left(x\\right)",
  "\\middle": "\\left(x\\middle|y\\right)",
  "\\hline": "\\begin{array}{c}\\hline x\\end{array}",
  "\\hdashline": "\\begin{array}{c}\\hdashline x\\end{array}",
  "\\begin": "\\begin{matrix}x\\end{matrix}",
  "\\end": "\\begin{matrix}x\\end{matrix}",
  "\\global": "\\global\\def\\foo{x}\\foo",
  "\\long": "\\long\\def\\foo{x}\\foo",
  "\\char": "\\char65",
  "\\bgroup": "\\bgroup x\\egroup",
  "\\egroup": "\\bgroup x\\egroup",
  "\\tmspace": "a\\tmspace+{3mu}{.1667em}b",
  "\\(": "\\text{\\(x\\)}",
  "\\)": "\\text{\\(x\\)}",
  $: "\\text{$x$}",
  "\\colorbox": "\\colorbox{yellow}{b}",
  "\\fcolorbox": "\\fcolorbox{red}{yellow}{b}",
};
const BODIES = ["a&b\\\\c&d", "a&b", "a\\\\b", "a"];

function formulaWith(name) {
  if (TOGETHER[name]) return TOGETHER[name];
  const spelled = /^\\.*[a-z]$/iu.test(name) ? name + " " : name;
  return FORMS.split("|")
    .map((form) => form.replaceAll("N", () => spelled))
    .find(accepts);
}

function formulaIn(environment) {
  return ["", "{cc}", "{2}", "{c}"]
    .flatMap((columns) => BODIES.map((body) => `\\begin{${environment}}${columns}${body}\\end{${environment}}`))
    .find(accepts);
}

/** Every name the installed KaTeX defines, with a formula that uses it. Names with an @ are its own affair. */
export function katexNames() {
  const { math, text } = katex.symbols;
  const names = new Set([math, text, katex.functions, katex.macros].flatMap(Object.keys));
  return [
    ...[...names]
      .filter((name) => !name.includes("@") && !name.startsWith("\\\\"))
      .map((name) => ({ name, tex: formulaWith(name) })),
    ...Object.keys(katex.environments).map((name) => ({ name, tex: formulaIn(name) })),
  ];
}

/** KaTeX's stylesheet with its fonts inside, for a page that has no other files. */
export function stylesheet() {
  const folder = join(dirname(file));
  return readFileSync(join(folder, "katex.min.css"), "utf8").replace(
    /url\((fonts\/[\w-]+\.woff2)\)/g,
    (_, font) => `url(data:font/woff2;base64,${readFileSync(join(folder, font)).toString("base64")})`,
  );
}

export const html = (tex) => katex.renderToString(tex, { ...options, output: "html" });
