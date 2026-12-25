import "katex/contrib/mhchem";

// KaTeX decides what a formula may say. These are the commands of LaTeX and its common packages it does not know, said
// in ones it does. A command without a line here fails in a formula, and its answer shows text.

const named = (target, names) => names.split(" ").map((name) => [`\\${name}`, target]);

/** Other names for one thing: older ones, those of unicode-math and those of single packages. */
const ALIASES = [
  ...named("\\mathrm", "mathup symup symrm mathsfup"),
  ...named("\\mathbf", "mathbfup symbf symbfup"),
  ...named("\\boldsymbol", "mathbfit symbfit"),
  ...named("\\mathnormal", "mit symnormal"),
  ...named("\\mathit", "symit"),
  ...named("\\mathbb", "mathds mathbbm symbb"),
  ...named("\\mathcal", "symcal"),
  ...named("\\mathscr", "scr symscr"),
  ...named("\\mathfrak", "symfrak"),
  ...named("\\mathsf", "symsf symsfup"),
  ...named("\\mathsfit", "symsfit"),
  ...named("\\mathtt", "symtt"),
  ...named("\\text", "mbox textsc textup"),
  ...named("\\textit", "textsl"),
  ...named("\\fbox", "framebox"),
  ...named("\\sout", "st"),
  ...named("\\tiny", "Tiny"),
  ...named("\\overgroup", "overparen wideparen overarc"),
  ...named("\\undergroup", "underparen underarc"),
  ...named("\\xrightarrow", "xlongrightarrow"),
  ...named("\\xleftarrow", "xlongleftarrow"),
  ...named("\\llap", "textllap"),
  ...named("\\rlap", "textrlap"),
  ...named("\\clap", "textclap"),
  ...named("\\mathllap", "crampedllap"),
  ...named("\\mathrlap", "crampedrlap"),
  ...named("\\mathclap", "crampedclap"),
  ...named("\\substack", "crampedsubstack"),
  ...named("\\not", "centernot"),
  ...named("\\quad", "hfill hfil"),
];

const TEX = {
  "𝟙": "\\mathbb{1}",
  "\\abs": "\\@ifstar\\@abs\\@@abs",
  "\\@abs": "\\lvert#1\\rvert",
  "\\@@abs": "\\left\\lvert#1\\right\\rvert",
  "\\norm": "\\@ifstar\\@norm\\@@norm",
  "\\@norm": "\\lVert#1\\rVert",
  "\\@@norm": "\\left\\lVert#1\\right\\rVert",
  "\\ketbra": "\\left|#1\\middle\\rangle\\middle\\langle#2\\right|",
  "\\Ketbra": "\\ketbra{#1}{#2}",
  "\\ev": "\\left\\langle#1\\right\\rangle",
  "\\comm": "\\left[#1,#2\\right]",
  "\\dd": "\\mathop{}\\!\\mathrm{d}#1",
  "\\grad": "\\boldsymbol\\nabla",
  "\\curl": "\\boldsymbol\\nabla\\times",
  "\\vb": "\\mathbf{#1}",
  "\\tr": "\\operatorname{tr}",
  "\\Tr": "\\operatorname{Tr}",
  "\\rank": "\\operatorname{rank}",
  "\\iiiint": "\\mathop{\\int\\mkern-8mu\\int\\mkern-8mu\\int\\mkern-8mu\\int}\\nolimits",
  "\\idotsint": "\\mathop{\\int\\cdots\\int}\\nolimits",
  "\\overunderset": "\\overset{#1}{\\underset{#2}{#3}}",
  "\\stackbin": "\\mathbin{\\overset{#1}{#2}}",
  "\\sideset": "\\mathop{{\\vphantom{#3}}#1#3\\nolimits#2}\\limits",
  "\\prescript": "{\\vphantom{#3}}^{#1}_{#2}#3",
  "\\splitfrac": "\\genfrac{}{}{0pt}{1}{\\htmlClass{flush-left}{#1\\qquad}}{\\htmlClass{flush-right}{\\qquad#2}}",
  "\\splitdfrac": "\\genfrac{}{}{0pt}{0}{\\htmlClass{flush-left}{#1\\qquad}}{\\htmlClass{flush-right}{\\qquad#2}}",
  "\\cancelto": "\\htmlClass{cancel-to}{\\cancel{#2}}^{\\mkern6mu#1}",
  "\\bigtimes": "\\operatorname*{\\vcenter{\\hbox{\\huge$\\times$}}}",
  "\\nuparrow": "\\mathrel{\\not\\uparrow}",
  "\\ndownarrow": "\\mathrel{\\not\\downarrow}",
  "\\cramped": "{#1}",
  "\\mathmbox": "{#1}",
  "\\strut": "\\vphantom{(}",
  "\\mspace": "\\mskip{#1}",
  "\\skew": "\\@gobble{#1}#2{#3}",
  "\\leftroot": "\\@gobble{#1}",
  "\\uproot": "\\@gobble{#1}",
  "\\matrix": "\\begin{matrix}#1\\end{matrix}",
  "\\pmatrix": "\\begin{pmatrix}#1\\end{pmatrix}",
  "\\cases": "\\begin{cases}#1\\end{cases}",
  "\\eqalign": "\\begin{aligned}#1\\end{aligned}",
  "\\displaylines": "\\begin{gathered}#1\\end{gathered}",
  "\\intertext": "\\text{#1}\\nonumber\\\\",
  "\\textsuperscript": "$^{\\text{#1}}$",
  "\\textsubscript": "$_{\\text{#1}}$",
  // A formula stands alone: what refers to another one is said as it is written.
  "\\label": "\\@gobble{#1}",
  "\\ref": "\\text{#1}",
  "\\eqref": "(\\text{#1})",
  "\\require": "\\@gobble{#1}",
  "\\vspace": "\\@gobble{#1}",
  "\\DeclareMathOperator": "\\@ifstar\\@limits\\@operator",
  "\\@operator": "\\def#1{\\operatorname{#2}}",
  "\\@limits": "\\def#1{\\operatorname*{#2}}",
  "\\DeclarePairedDelimiter": "\\def#1{\\@ifstar{\\@sized{#2}{#3}}{\\@plain{#2}{#3}}}",
  "\\@plain": "#1#3#2",
  "\\@sized": "\\left#1#3\\right#2",
};

/** Environments KaTeX has under another name, each with what opens and what closes it. */
const ENVIRONMENTS = new Map([
  ...["", "*"].flatMap((star) => [
    [`flalign${star}`, [`\\begin{align${star}}`, `\\end{align${star}}`]],
    [`xalignat${star}`, [`\\begin{alignat${star}}`, `\\end{alignat${star}}`]],
    ...Object.entries({ p: "()", b: "[]", B: ["\\{", "\\}"], v: "||", V: ["\\|", "\\|"] }).map(
      ([kind, [left, right]]) => [
        `${kind}smallmatrix${star}`,
        [`\\left${left}\\begin{smallmatrix}`, `\\end{smallmatrix}\\right${right}`],
      ],
    ),
  ]),
  ["xxalignat", ["\\begin{alignat*}", "\\end{alignat*}"]],
  ["smallmatrix*", ["\\begin{smallmatrix}", "\\end{smallmatrix}"]],
  ["lgathered", ["\\begin{darray}{l}", "\\end{darray}"]],
  ["rgathered", ["\\begin{darray}{r}", "\\end{darray}"]],
  ["crampedsubarray", ["\\begin{subarray}", "\\end{subarray}"]],
  ["displaymath", ["\\begin{equation*}", "\\end{equation*}"]],
  ["math", ["{", "}"]],
]);

const spelled = (tokens) => tokens.map(({ text }) => (/^\\[a-z@]+$/iu.test(text) ? `${text} ` : text)).join("");

/** What stands up to the \end of an environment: rows of cells, each with the break that ends it. */
function rowsOf(context) {
  const rows = [{ cells: [[]], end: "" }];
  let depth = 0;
  for (;;) {
    const token = context.popToken();
    const { text } = token;
    if (text === "EOF") throw new Error("An environment has no end.");
    if (text === "\\end" && depth === 0) {
      context.consumeArg();
      break;
    }
    if (text === "{" || text === "\\begin") depth++;
    if (text === "}" || text === "\\end") depth--;
    if (depth === 0 && (text === "\\\\" || text === "\\cr")) {
      const space = context.future().text === "[" ? `[${spelled(optional(context).toReversed())}]` : "";
      rows.at(-1).end = `\\\\${space}`;
      rows.push({ cells: [[]], end: "" });
    } else if (depth === 0 && text === "&") rows.at(-1).cells.push([]);
    else rows.at(-1).cells.at(-1).push(token);
  }
  return rows.map(({ cells, end }) => ({ cells: cells.map(spelled), end }));
}

/** An environment KaTeX lacks, as another one with its rows written anew. */
const rewritten = (name, line) => (context) => {
  const rows = rowsOf(context);
  return `\\begin{${name}}${rows.map((row, index) => line(row.cells, index, rows) + row.end).join("")}\\end{${name}}`;
};

/**
 * The first line stands at the left, the last one at the right, and those between in the middle. All of them have one
 * number, at the last line, unless one of them says otherwise.
 */
function multline(cells, index, rows) {
  const line = cells.join("");
  const last = rows.length - 1;
  const own = rows.some((row) => /\\(?:tag|notag|nonumber) /u.test(row.cells.join("")));
  if (index === last) return `\\htmlClass{flush-right}{\\displaystyle\\qquad ${line}}${own ? "\\nonumber " : ""}`;
  return `${index ? line : `\\htmlClass{flush-left}{\\displaystyle ${line}\\qquad}`}\\nonumber `;
}

/** The relation in the middle has a column of its own there, and begins the right side of an align. */
const relation = ([left, ...right]) => (right.length ? `${left}&${right.join(" ")}` : left);

/** Cases whose conditions are text. */
const conditions = ([value, condition]) => (condition ? `${value}&\\text{${condition}}` : value);

const REWRITTEN = new Map([
  ["multline", rewritten("gather", multline)],
  ["multline*", rewritten("gather*", multline)],
  ["multlined", rewritten("gathered", multline)],
  ["eqnarray", rewritten("align", relation)],
  ["eqnarray*", rewritten("align*", relation)],
  ...["cases", "dcases", "rcases", "drcases"].map((name) => [`${name}*`, rewritten(name, conditions)]),
]);

const environment = (command, side) => (context) => {
  const { tokens, start, end } = context.consumeArg();
  const name = spelled(tokens.toReversed());
  if (side === 0 && REWRITTEN.has(name)) return REWRITTEN.get(name)(context);
  if (ENVIRONMENTS.has(name)) return ENVIRONMENTS.get(name)[side];
  const itself = start.range(end, command);
  itself.noexpand = true;
  return { tokens: [end, ...tokens, start, itself], numArgs: 0 };
};

function optional(context) {
  context.consumeSpaces();
  if (context.future().text !== "[") return undefined;
  context.popToken();
  return context.consumeArg(["]"]).tokens;
}

/**
 * The last definition holds, as when a paper loads its packages first. An optional first argument has a default. One
 * that only provides a command leaves alone what KaTeX or the formula has, but not what this file adds to them.
 */
const define = (provides) => (context) => {
  if (context.future().text === "*") context.popToken();
  const [{ text: name }] = context.consumeArg().tokens;
  const numArgs = Number(optional(context)?.[0]?.text ?? 0);
  const preset = optional(context);
  const { tokens } = context.consumeArg();
  const whole = { tokens, numArgs };
  const added = name in COMMANDS && context.macros.get(name) === COMMANDS[name];
  if (provides && context.isDefined(name) && !added) return "";
  context.macros.set(
    name,
    preset
      ? (inner) => {
          const first = optional(inner) ?? preset;
          const rest = inner.consumeArgs(numArgs - 1);
          const filled = tokens.toReversed().flatMap((token, index, all) => {
            if (all[index - 1]?.text === "#") return [first, ...rest][Number(token.text) - 1]?.toReversed() ?? [];
            return token.text === "#" ? [] : [token];
          });
          return { tokens: filled.reverse(), numArgs: 0 };
        }
      : whole,
  );
  return "";
};

/** \dv{f}{x}, \dv{x} and \dv[2]{f}{x}. */
const derivative = (d) => (context) => {
  const order = optional(context);
  const power = order ? `^{${spelled(order.toReversed())}}` : "";
  const first = spelled(context.consumeArg().tokens.toReversed());
  const second = context.future().text === "{" ? spelled(context.consumeArg().tokens.toReversed()) : undefined;
  const [above, below] = second === undefined ? ["", first] : [first, second];
  return `\\frac{${d}${power}${above}}{${d}{${below}}${power}}`;
};

/** Boxes that take their size or their looks in brackets, which a formula in a terminal can do without. */
const plainBox = (context) => {
  while (optional(context));
  return "{#1}";
};

const FUNCTIONS = {
  "\\begin": environment("\\begin", 0),
  "\\end": environment("\\end", 1),
  "\\newcommand": define(false),
  "\\renewcommand": define(false),
  "\\providecommand": define(true),
  "\\dv": derivative("\\mathrm{d}"),
  "\\pdv": derivative("\\partial "),
  "\\mathmakebox": plainBox,
  "\\bbox": plainBox,
  "\\@gobble": (context) => {
    context.consumeArg();
    return "";
  },
  // These write to the console, which here is the screen of the terminal interface.
  "\\message": "\\@gobble{#1}",
  "\\errmessage": "\\@gobble{#1}",
  "\\show": "\\@gobble{#1}",
  "\\includegraphics": () => {
    throw new Error("A formula cannot load a picture.");
  },
};

const COMMANDS = { ...Object.fromEntries(ALIASES), ...TEX, ...FUNCTIONS };

/** For KaTeX's option macros. A formula adds its own definitions to the object it gets, so it needs a new one. */
export const latexCommands = () => ({ ...COMMANDS });
