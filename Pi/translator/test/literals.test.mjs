import assert from "node:assert/strict";
import test from "node:test";
import { canReuseTranslation, protectLiterals, translateOutput, translatePrompt } from "../shared/core.mjs";
import { LITERAL_RULES_VERSION, needsTranslation, proseText, splitLiterals } from "../shared/literals.mjs";
import { answer, config, markersIn, messageText } from "./fixtures/literal-translation.mjs";

const prose = (zh, en) => ({ zh, en, literal: false });
// Masked locally: the translator never sees these bytes.
const literal = (text) => ({ zh: text, en: text, literal: true });
// Left to the translator, which keeps it verbatim in these fixtures.
const kept = (text) => ({ zh: text, en: text, literal: false });
// Ambiguous when glued to Chinese, certain once English puts spaces around it.
const keptInChinese = (text) => ({ zh: text, en: text, literal: { zh: false, en: true } });
const isLiteral = (part, language) => (typeof part.literal === "object" ? part.literal[language] : part.literal);
const fixtureText = (parts, language) => parts.map((part) => part[language]).join("");

// Adjacent spans may be split differently without changing protection.
// Compare their coverage, not an incidental choice of segment granularity.
function coalesce(parts) {
  const result = [];
  for (const part of parts) {
    const previous = result.at(-1);
    if (previous?.literal === part.literal) previous.text += part.text;
    else result.push({ text: part.text, literal: part.literal });
  }
  return result;
}

function assertPartitionAndRoundTrip(parts, language) {
  const original = fixtureText(parts, language);
  const expected = parts.map((part) => ({ text: part[language], literal: isLiteral(part, language) }));
  const segments = splitLiterals(original);
  let offset = 0;
  for (const segment of segments) {
    assert.equal(typeof segment.literal, "boolean");
    assert.equal(typeof segment.text, "string");
    assert.ok(segment.text.length > 0, "Segments must not be empty");
    assert.equal(
      segment.text,
      original.slice(offset, offset + segment.text.length),
      "Segments must cover the source in order, without overlaps or omissions",
    );
    offset += segment.text.length;
  }
  assert.equal(offset, original.length);
  assert.equal(segments.map((part) => part.text).join(""), original);
  assert.deepEqual(coalesce(segments), coalesce(expected), `${language}: literal/prose boundaries`);
  assert.equal(
    proseText(original),
    segments
      .filter((part) => !part.literal)
      .map((part) => part.text)
      .join(" "),
  );

  const protectedText = protectLiterals(original);
  const protectedValues = segments.filter((part) => part.literal).map((part) => part.text);
  assert.deepEqual(
    protectedText.state.literals.map(({ value }) => value),
    protectedValues,
  );
  const tokens = protectedText.state.literals.map(({ token }) => token);
  assert.equal(new Set(tokens).size, tokens.length, "Each occurrence needs its own marker");
  assert.deepEqual(markersIn(protectedText.text), tokens, "Markers must not be nested");
  for (const token of tokens) assert.equal(original.includes(token), false, "A marker never occurs in the source");
  let index = 0;
  assert.equal(protectedText.text, segments.map((part) => (part.literal ? tokens[index++] : part.text)).join(""));
  assert.equal(protectedText.restore(protectedText.text), original, "Restoration must preserve every original byte");
}

// Replace only fixture prose that is still visible to the stub translator.
// A scanner that hides a label or exposes a literal cannot pass the final exact
// comparison merely because the stub happens to echo its input.
function translateFixtureProse(text, parts, from, to) {
  const replacements = new Map(
    parts.filter((part) => !isLiteral(part, from) && part[from] !== part[to]).map((part) => [part[from], part[to]]),
  );
  if (!replacements.size) return text;
  const escaped = [...replacements.keys()]
    .sort((a, b) => b.length - a.length)
    .map((value) => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"));
  return text.replace(new RegExp(escaped.join("|"), "gu"), (value) => replacements.get(value));
}

// Whitelisted: certainly not prose, so masked locally even when they hold Han.
const whitelisted = [
  ["inline code with Han", '`const 名称 = "中文";`'],
  ["double backticks with embedded backticks", "``render(`中文`)``"],
  ["multiline inline code with CRLF", "`第一行\r\n第二行`"],
  ["URL with balanced parentheses", "https://example.test/docs_(draft)"],
  ["URL with nested parentheses and query", "https://example.test/a_(v(2))?q=(x)#frag"],
  ["URL with percent-encoded Han", "https://example.test/search?q=%E4%B8%AD%E6%96%87&lang=zh#top"],
  ["URL with an IPv6 host", "http://[::1]:8080/health"],
  ["www URL", "www.example.test/docs"],
  ["mailto URL", "mailto:team@example.test"],
  ["email address", "zhang.san+dev@example.co.uk"],
  ["POSIX absolute path", "/srv/app/config.yaml"],
  ["home relative path", "~/projects/notes.md"],
  ["explicit relative path", "./scripts/build.sh"],
  ["parent relative path", "../shared/core.mjs"],
  ["Windows drive path", String.raw`C:\Work\demo\report.docx`],
  ["Windows forward-slash drive path", "d:/work/notes.txt"],
  ["UNC path", String.raw`\\server\share\doc.md`],
  ["file mention", "@src/components/App.tsx"],
  ["slash command (an absolute-path token, harmless)", "/translator"],
  ["double-quoted path with Han and spaces", '"./资料/年度 报告.md"'],
  ["quoted basename with Han and spaces", '"中文 文件.md"'],
  ["single-quoted Windows path with Han", String.raw`'C:\共享文件\中文 报告.md'`],
  ["curly-quoted path with spaces", "“/共享/中文 报告.md”"],
  ["quoted path with escaped-looking quotes", '"./资料/年度 修订.md"'],
  ["inline dollar math with Han text", String.raw`$\text{中文}+x$`],
  ["parenthesized TeX math", String.raw`\(\text{中文}+x\)`],
  ["bracketed TeX math", String.raw`\[\text{中文}+x\]`],
  ["wikilink with heading", "[[中文目录/说明#中文标题]]"],
  ["wikilink with alias", "[[中文目录/说明|中文别名]]"],
  ["HTML code element", '<code data-path="./中文.md">中文 <b>值</b> &amp;</code>'],
  ["HTML pre element", '<pre class="语言">中文\n  ./资料.md\n</pre>'],
  ["HTML script element", '<script>const 名称 = "中文";</script>'],
  ["HTML style element", '<style>.中文::after { content: "说明"; }</style>'],
];

// Bounded names are masked before either translator sees the source, not
// classified after translation. Their exact bytes are part of cache integrity.
const boundedLiterals = [
  ["Chinese basename", "中文说明.md"],
  ["multiple filename extensions", "数据备份.tar.gz"],
  ["supplementary Han filename", "\u{20000}说明.ts"],
  ["decomposed Unicode filename", "配置-e\u0301.json"],
  ["filename with line and column", "组件.ts:12:3"],
  ["Han relative path", "资料/年度报告.md"],
  ["Han folder with a closing separator", "./资料/归档/"],
  ["Han home path", "~/项目/资料.md"],
  ["Han POSIX path", "/工作区/中文/说明.md"],
  ["Han Windows path", String.raw`C:\工作区\中文\说明.md`],
  ["Han UNC path", String.raw`\\服务器\共享\文档.md`],
  ["Han file mention", "@src/组件.ts"],
  ["Han URL ending in an extension", "https://example.test/文档_(草稿).html"],
  ["unquoted environment assignment", "LABEL=中文"],
  ["ASCII basename", "README.md"],
  ["bare ASCII relative path", "src/app.ts"],
  ["bare Windows relative path", String.raw`src\app.ts`],
  ["relative directories with a closing separator", "src/components/"],
  ["Han relative directories with a closing separator", "资料/归档/"],
  ["Han identifier", "用户表_v2"],
  ["ASCII snake case", "user_name"],
  ["camelCase identifier", "loadConfig"],
  ["PascalCase identifier", "TaskList"],
  ["setting", "MODE=production"],
  ["flag with a value", "--mode=production"],
  ["flag with a path", "--base=/app/"],
  ["flag", "--verbose"],
  ["dotfile", ".gitignore"],
  ["version", "v0.6.3"],
  ["ASCII mention", "@example"],
  ["short Han mention", "@张三"],
];

// Uncertain for the input gate: their Chinese may be prose, so an English prompt
// holding one is translated. A link or path that ends in Chinese may have prose
// running into it. Their ASCII part (a domain, a flag, a path prefix) is never
// English prose, so a Chinese answer holding one stays Chinese. The translator
// keeps them here; returned text is not semantically reviewed.
const uncertainForGates = [
  ["Han email", "作者@example.test"],
  ["quoted option assignment", '--title="中文 标题"'],
  ["Han explicit relative path", "./资料/归档"],
  ["Han URL", "https://example.test/文档_(草稿)"],
  ["Han Windows folder", String.raw`D:\备份`],
];
const chineseInEnglish = { input: { zh: true, en: true } };
const bothTranslated = { input: { zh: true, en: true }, output: { zh: true, en: true } };

const fixtures = [
  ...whitelisted.map(([name, value]) => ({
    name: `whitelisted ${name}`,
    parts: [prose("请检查 ", "Please inspect "), literal(value), prose(" 并解释。", " and explain.")],
  })),
  ...boundedLiterals.map(([name, value]) => ({
    name: `bounded literal: ${name}`,
    parts: [prose("请检查 ", "Please inspect "), literal(value), prose(" 并解释。", " and explain.")],
  })),
  ...uncertainForGates.map(([name, value]) => ({
    name: `left to the translator, prose for the input gate: ${name}`,
    gates: chineseInEnglish,
    parts: [prose("请检查 ", "Please inspect "), kept(value), prose(" 并解释。", " and explain.")],
  })),
];
// English words left outside literals (a glued jargon word, JSON keys, tag and
// attribute names, indented code) make a Chinese text English enough to translate
// for display; quoted Chinese left in English makes it Chinese enough to translate.
const chineseWithEnglish = { output: { zh: true, en: true } };
fixtures.push(
  {
    name: "the screenshot: a URL glued to Chinese on both sides masks the URL alone",
    gates: chineseWithEnglish,
    parts: [
      prose("请阅读", "Please read "),
      literal("https://claude.dev/blog/getting-started-with-claude-code-mods/"),
      prose(
        "，然后告诉我mods的工作原理，尤其是那张调用链的图",
        ", then tell me how mods work, especially that call chain diagram.",
      ),
    ],
  },
  {
    name: "a URL running straight into Chinese is left whole to the translator",
    parts: [
      prose("看看", "Look at "),
      keptInChinese("https://example.com/docs"),
      prose("然后总结", " and summarize it"),
    ],
  },
  {
    name: "a path ending in an extension may run straight into Chinese",
    parts: [prose("在", "Add a log in "), literal("/srv/demo/app/src/main.ts"), prose("里加一个日志", ".")],
  },
  {
    name: "a path running straight into Chinese without an extension is left to the translator",
    parts: [prose("检查", "Check the permissions of "), keptInChinese("/tmp/test"), prose("文件夹里的权限", " folder")],
  },
  {
    name: "JSON is left to the translator, except a quoted path inside it",
    gates: bothTranslated,
    parts: [
      prose("请检查：", "Inspect: "),
      kept('{"路径":'),
      literal('"./资料/报告.md"'),
      kept(',"nested":{"items":["中文"]}}'),
    ],
  },
  {
    name: "HTML attributes are left to the translator, except a quoted path",
    gates: bothTranslated,
    parts: [
      prose("请查看 ", "Inspect "),
      kept("<img src="),
      literal('"图片/中文 截图.png"'),
      kept(' alt="中文替代文字">'),
      prose(" 后解释。", " and explain."),
    ],
  },
  {
    name: "adjacent Chinese URL punctuation",
    parts: [
      prose("请访问：", "See: "),
      literal("https://example.test/docs_(draft)"),
      prose("，然后解释。", ", then explain."),
    ],
  },
  {
    name: "parentheses outside a balanced URL",
    parts: [
      prose("请查看（", "See ("),
      literal("https://example.test/docs_(draft)"),
      prose("），然后解释。", "), then explain."),
    ],
  },
  {
    name: "ASCII parentheses around a URL with its own parentheses",
    parts: [prose("文档在(", "The docs are in ("), literal("https://example.com/a_(b)/c"), prose(")里", ")")],
  },
  {
    name: "Markdown link destination, not its label",
    parts: [
      prose("请阅读 [说明]", "Read [Guide]"),
      literal("(./文档/中文说明.md)"),
      prose(" 后解释。", " and explain."),
    ],
  },
  {
    name: "Markdown destination with spaces and a title",
    parts: [
      prose("请阅读 [说明]", "Read [Guide]"),
      literal('(资料/年度 报告.md "中文标题")'),
      prose(" 后解释。", " and explain."),
    ],
  },
  {
    name: "Markdown destination with balanced parentheses",
    parts: [
      prose("请阅读 [说明]", "Read [Guide]"),
      literal('(https://example.test/资料_(草稿) "中文 (提示)")'),
      prose(" 后解释。", " and explain."),
    ],
  },
  {
    name: "Markdown reference identifiers and definitions; a title stays prose",
    parts: [
      prose("请阅读 [说明]", "Read [Guide]"),
      literal("[手册]"),
      prose("。\n\n", ".\n\n"),
      literal("[手册]: ./资料/说明.md"),
      prose(' "中文标题"', ' "Chinese title"'),
    ],
  },
  {
    name: "Markdown shortcut and collapsed references",
    parts: [
      prose("请阅读 ", "Read "),
      literal("[手册]"),
      prose(" 和 ", " and "),
      literal("[手册][]"),
      prose("。\n\n", ".\n\n"),
      literal("[手册]: <./资料/中文 说明.md>"),
    ],
  },
  {
    name: "footnote identifiers remain literal but footnote bodies are prose",
    parts: [
      prose("请看注释", "See the note"),
      literal("[^备注]"),
      prose("。\n\n", ".\n\n"),
      literal("[^备注]"),
      prose(": 请先阅读 ", ": First read "),
      literal("中文说明.md"),
      prose("，然后继续。", ", then continue."),
    ],
  },
  {
    name: "display math",
    parts: [
      prose("请解释：\n", "Explain:\n"),
      literal("$$\n\\text{中文} = x + y\n$$"),
      prose("\n不要改公式。", "\nDo not change the formula."),
    ],
  },
  {
    name: "two inline formulas",
    parts: [
      prose("证明 ", "Prove "),
      literal(String.raw`$\sum_{i=1}^{n} i = \frac{n(n+1)}{2}$`),
      prose("，并说明当 ", ", and explain the order of growth as "),
      literal(String.raw`$n \to \infty$`),
      prose(" 时的增长阶。", "."),
    ],
  },
  {
    name: "backtick fence containing nested literal syntax",
    parts: [
      prose("请检查：\n", "Inspect:\n"),
      literal('```js\nconst 中文 = "./资料.md"; // https://example.test/中文\n```'),
      prose("\n然后解释。", "\nThen explain."),
    ],
  },
  {
    name: "tilde fence with a longer closer",
    parts: [
      prose("请检查：\n", "Inspect:\n"),
      literal("~~~~text\n中文 `./资料.md`\n~~~~~"),
      prose("\n然后解释。", "\nThen explain."),
    ],
  },
  {
    name: "long backtick fence with a shorter embedded fence",
    parts: [
      prose("请检查：\n", "Inspect:\n"),
      literal("````markdown\n```js\n中文\n```\n````"),
      prose("\n然后解释。", "\nThen explain."),
    ],
  },
  {
    name: "blockquote fence",
    parts: [
      prose("请检查：\n", "Inspect:\n"),
      literal("> ```js\n> const 路径 = '中文';\n> ```"),
      prose("\n然后解释。", "\nThen explain."),
    ],
  },
  {
    name: "closed CRLF fence",
    parts: [prose("请检查：\r\n", "Inspect:\r\n"), literal("  ```ts\r\nconst 路径 = '中文';\r\n  ```")],
  },
  {
    name: "unclosed CRLF fence retains the trailing newline",
    parts: [prose("请检查：\r\n", "Inspect:\r\n"), literal("```js\r\nconst 路径 = '中文';\r\n")],
  },
  { name: "unclosed tilde fence", parts: [prose("请检查：\n", "Inspect:\n"), literal("~~~text\n保留路径 ./中文.txt")] },
  {
    name: "unclosed HTML code block",
    parts: [prose("请检查：\n", "Inspect:\n"), literal('<code class="中文">保留中文\n./中文.md')],
  },
  {
    name: "indented code is left to the translator",
    gates: bothTranslated,
    parts: [
      prose("请检查：\n\n", "Inspect:\n\n"),
      kept('    const title = "中文";'),
      prose("\n\n然后解释。", "\n\nThen explain."),
    ],
  },
  {
    name: "a closing HTML tag is not a path",
    gates: chineseWithEnglish,
    parts: [
      prose("把 ", "Wrap "),
      kept("<code-example>"),
      prose("示例", "the example"),
      kept("</code-example>"),
      prose(" 包起来", " in it"),
    ],
  },
);

const plainFixtures = [
  ["double-quoted instruction", '"请检查并解释"', '"Please inspect and explain"'],
  ["single-quoted instruction", "'不要修改原文'", "'Do not change the original text'"],
  ["curly-quoted instruction", "“请检查并解释”", "“Please inspect and explain”"],
  ["curly single-quoted instruction", "‘不要改写原意’", "‘Do not change the meaning’"],
  ["parenthesized instruction", "请检查（然后解释原因）", "Please inspect (then explain why)"],
  ["ASCII parenthesized instruction", "请检查 (先阅读，再解释)", "Please inspect (read first, then explain)"],
  ["unresolved bracketed prose", "[请先检查]", "[Please inspect first]"],
  ["braced prose, not JSON", "{请先检查}", "{Please inspect first}"],
  ["invalid JSON remains prose", '["请检查", 然后解释]', '["Please inspect", then explain]'],
  ["currency is not math", "请使用 $5 预算并解释。", "Use a $5 budget and explain."],
  ["a currency range is not math", "预算是 $5 到 $10。", "The budget is $5 to $10."],
  ["escaped dollar sign is not math", String.raw`请保留 \$ 标签并解释`, String.raw`Keep the \$ label and explain`],
  ["a regex end anchor is not math", String.raw`匹配 ^\d{4}$ 这种`, String.raw`Match something like ^\d{4}$`],
  ["Chinese and/or is prose", "和/或", "and/or"],
  ["ordinary indented continuation", "请检查\n    然后解释。", "Please inspect\n    Then explain."],
].map(([name, zh, en]) => ({ name, parts: [prose(zh, en)] }));

test("literal rules invalidate the previous masking contract", () => {
  assert.equal(LITERAL_RULES_VERSION, "literal-whitelist-v10");
});

test("empty input has no artificial segments or protected markers", () => {
  assert.deepEqual(splitLiterals(""), []);
  assert.equal(proseText(""), "");
  assert.equal(needsTranslation(""), false);
  assert.equal(needsTranslation("", { output: true }), false);
  const protectedText = protectLiterals("");
  assert.equal(protectedText.text, "");
  assert.equal(protectedText.restore(""), "");
});

for (const { name, parts, gates } of [...fixtures, ...plainFixtures]) {
  test(`partition, exact restoration, and language gates: ${name}`, () => {
    for (const language of ["zh", "en"]) {
      assertPartitionAndRoundTrip(parts, language);
      const text = fixtureText(parts, language);
      assert.equal(
        needsTranslation(text),
        gates?.input?.[language] ?? language === "zh",
        "Input gates must inspect prose only",
      );
      assert.equal(
        needsTranslation(text, { output: true }),
        gates?.output?.[language] ?? language === "en",
        "Output gates must inspect prose only",
      );
    }
  });

  test(`stubbed translation restores exact literals in both directions: ${name}`, async () => {
    for (const [from, to, translate] of [
      ["zh", "en", translatePrompt],
      ["en", "zh", translateOutput],
    ]) {
      let calls = 0;
      const result = await translate(fixtureText(parts, from), {
        config,
        complete: (context) => {
          calls++;
          assert.equal(context.messages.length, 1);
          assert.equal(context.tools, undefined);
          for (const part of parts.filter((p) => isLiteral(p, from))) {
            assert.equal(
              messageText(context).includes(part[from]),
              false,
              "A whitelisted literal never reaches the translator",
            );
          }
          return answer(translateFixtureProse(messageText(context), parts, from, to));
        },
      });
      assert.equal(calls, 1, `${from}: prose must trigger exactly one local completion`);
      assert.equal(result.status, "translated", result.error);
      assert.equal(result.text, fixtureText(parts, to), `${from}: prose changes, literal bytes do not`);
    }
  });
}

test("ambiguous glued text is not promoted to a bounded Han literal", () => {
  const explicit = /^(?:`|~~~|```|> ```|\$|\\[([]|\[\[|\[|\(|<(?:pre|code|script|style)|["'“‘])/u;
  const glued = [
    "请阅读https://claude.dev/blog/x/，然后告诉我",
    "看https://a.com/b然后",
    "打开README.md然后",
    "抄送李四<lisi@example.com>吧",
    "在/srv/demo/a.md里面",
    "检查/tmp/test文件夹",
    "把~/项目/资料.md发我",
    "用@张三的配置",
    "把C:\\工作区\\说明.md复制",
    "访问http://127.0.0.1:8080/健康检查",
    "运行npm run build -- --base=/app/之后",
    "和/或",
    "第2版/第3版",
    "请查看data_北京.csv",
    "把LABEL=中文设好",
    "邮件发到作者@example.test",
  ];
  for (const text of glued) {
    for (const part of splitLiterals(text).filter((p) => p.literal)) {
      assert.ok(explicit.test(part.text) || !/\p{Script=Han}/u.test(part.text), `${text}: ${part.text}`);
    }
    assert.equal(needsTranslation(text), true, text);
  }
  // A lone slash after Chinese joins two words; with a second slash it starts a path.
  for (const text of ["看看项目/Sample 的说明", "前端/backend，然后", "项目/Sample"]) {
    assert.deepEqual(
      splitLiterals(text).filter((p) => p.literal),
      [],
      text,
    );
  }
  assert.deepEqual(
    splitLiterals("检查/tmp/test 目录")
      .filter((p) => p.literal)
      .map((p) => p.text),
    ["/tmp/test"],
  );
});

test("placeholders are short, unique per occurrence, and absent from the source", () => {
  const text = "请比较 https://a.example/x 和 https://a.example/x，再看 `代码`";
  const { text: masked, state } = protectLiterals(text);
  assert.match(state.prefix, /^__PT_[a-f0-9]{8}_$/u);
  assert.deepEqual(markersIn(masked).length, 3);
  assert.equal(new Set(markersIn(masked)).size, 3);
  assert.equal(text.includes(state.prefix), false);
});

test("gates inspect source prose only; literal-only text bypasses in either direction", () => {
  assert.equal(
    needsTranslation("Rename 中文说明.md to guide.md and keep `中文` and LABEL=中文"),
    false,
    "Chinese only in names and code",
  );
  assert.equal(needsTranslation("Change the title to “你好”"), true, "Quoted Chinese is still Chinese prose");
  assert.equal(needsTranslation("Change the title to 你好"), true, "Bare Chinese prose is translated");
  assert.equal(needsTranslation("Support English/中文 input"), true, "One slash also joins prose");
  assert.equal(needsTranslation("“提交”"), true, "A prompt with no English at all is translated");
  assert.equal(needsTranslation("Rename 中文说明.md to guide.md.", { output: true }), true);
  assert.equal(needsTranslation("Set LABEL=中文 and quote “你好”.", { output: true }), true);
  assert.equal(
    needsTranslation("这是中文回答 with English.", { output: true }),
    true,
    "One English prose word makes an answer mixed",
  );
  assert.equal(needsTranslation("这个PR的CI一直fail", { output: true }), true, "Glued English words are prose too");
  assert.equal(
    needsTranslation(
      "已合并 PR #3，TaskList 的 `src/app.ts`、docs/config.md 和 https://example.com/x 都已更新，见 @example 的 v0.6.3。",
      { output: true },
    ),
    false,
    "Identifiers, code, paths, links and mentions keep an answer Chinese",
  );
  assert.equal(
    needsTranslation("看看https://example.com/docs然后总结", { output: true }),
    false,
    "A link glued to Chinese is still a link",
  );
  assert.equal(needsTranslation("OK", { output: true }), true, "An answer with no Chinese at all is English");
});

test("named output exemptions remain contextual and do not become masked literals", () => {
  for (const name of ["Markdown", "Mermaid", "Downloads", "Token", "Tokens"]) {
    const text = `已保存 ${name} 文档。`;
    assert.equal(proseText(text), text, name);
    assert.equal(needsTranslation(text), true, name);
    assert.equal(needsTranslation(text, { output: true }), false, name);
    assert.equal(needsTranslation(name, { output: true }), true, "A bare name is still an English answer");
    assert.equal(needsTranslation(`${text} Please review.`, { output: true }), true, name);
  }
});

test("gates set aside only certain names: anything Chinese prose may run into stays prose", () => {
  for (const text of [
    "Open https://example.com/docs然后总结",
    "Check /tmp/test文件夹",
    "Read 第一章intro.md",
    "Mail 作者@example.test",
    "Support English/中文 input",
    "See issue 问题#3",
    "Open src/组件/按钮 now",
    "Please check 我觉得这里有问题：src/app.ts",
    "Update 配置、README.md today",
    "Deploy to 生产环境.Thanks",
    "Ping @李四麻烦今天合并一下",
    "Copy it to D:\\备份里面",
    "See https://example.com/文档里的第三节",
    "Visit https://zh.wikipedia.org/wiki/中文 now",
  ])
    assert.equal(needsTranslation(text), true, text);
  for (const text of [
    "Rename 用户表_v2",
    "Set LABEL=中文",
    "Read 中文说明.md:12:3",
    "Copy C:\\工作区\\说明.md to D:\\备份\\",
    "Visit https://zh.wikipedia.org/wiki/中文.html now",
    "List ~/文档/ files",
    "Ask @张三",
    'Open "中文说明.md" now',
    "Read [[项目/计划#目标|计划]] and [guide](./资料/说明.md)",
  ])
    assert.equal(needsTranslation(text), false, text);
});

test("the gates stay fast on long unspaced runs that look like addresses or paths, and on marks that never close", () => {
  for (const text of [
    `中文 ${"“你好 ".repeat(25000)}`,
    `中文 ${"[a](b ".repeat(16000)}`,
    `中文 ${"\\(foo ".repeat(32000)}`,
    `中文 ${"[[1,2,".repeat(32000)}`,
    `中文 ${"x".repeat(100000)}@`,
    `中文 ${"a.".repeat(50000)}`,
    `中文 ${"QUJD+/=".repeat(15000)}`,
    `中文 ${`${"x".repeat(500)}@ `.repeat(200)}`,
    `中文 ${`${"ab.".repeat(150)}@x `.repeat(200)}`,
    `中文 ab${"-".repeat(100000)}x`,
    `中文 a${".".repeat(100000)}a`,
    `中文 a${"、".repeat(100000)}a`,
    `中文 a${'"'.repeat(100000)}a`,
    `中文 ${"a".repeat(100000)}`,
    `中文 ${`${"a".repeat(500)} `.repeat(200)}`,
    `中文 ${"中/a".repeat(33000)}`,
  ]) {
    const started = performance.now();
    needsTranslation(text);
    needsTranslation(text, { output: true });
    assert.ok(performance.now() - started < 2000, `${text.length} characters took too long`);
  }
});

test("cache integrity only requires certain source literals", () => {
  assert.equal(
    canReuseTranslation("请检查 中文/English 的支持", "Check the Chinese/English support"),
    true,
    "Only certain names must survive in a cached translation",
  );
  assert.equal(
    canReuseTranslation("请检查 中文说明.md", "Check the guide"),
    false,
    "A certain Chinese file name must survive",
  );
});

const literalOnlyCases = [
  ...whitelisted,
  ...boundedLiterals,
  ["fenced code", "```ts\r\nconst 标题 = '中文';\r\n```"],
  ["unclosed fence", "~~~text\n中文\n"],
  ["Markdown reference definition", "[手册]: <./中文 说明.md>"],
];
for (const [name, value] of literalOnlyCases) {
  test(`literal-only preflight skips both directions without runtime work: ${name}`, async () => {
    let starts = 0,
      calls = 0;
    const untouched = new Proxy({}, { get: () => assert.fail("A literal bypass touched runtime state") });
    const options = {
      config,
      onStart: () => {
        starts++;
      },
      complete: (context) => {
        calls++;
        return answer(messageText(context).replace("Read:\n", "请阅读：\n"));
      },
    };
    const bypass = { ...options, config: untouched, history: untouched, signal: untouched };
    for (const text of [value, `Read:\n${value}`]) {
      assert.equal(needsTranslation(text), false);
      assert.deepEqual(await translatePrompt(text, bypass), { status: "skipped", text });
    }
    assert.equal(needsTranslation(value, { output: true }), false, "Literal letters are not English prose");
    assert.deepEqual(await translateOutput(value, bypass), { status: "skipped", text: value });
    assert.equal(starts, 0, "Bypasses must not start trace/record work");
    assert.equal(calls, 0);

    const result = await translateOutput(`Read:\n${value}`, options);
    assert.equal(result.status, "translated", result.error);
    assert.equal(result.text, `请阅读：\n${value}`);
    assert.equal(starts, 1);
    assert.equal(calls, 1);
  });
}
