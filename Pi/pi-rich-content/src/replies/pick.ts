import { getNativeClipboard, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { markdownReader } from "../documents/markdown-parser.ts";
import { among } from "../documents/page/among.mjs";
import { decodeReferences } from "../markdown/html.ts";
import type { Token } from "../markdown/layout.ts";
import { layOut } from "../markdown/mathml.ts";
import { gistOf, quoteFrom, type Quote } from "./quote.ts";

const STACKS = new Set(["list", "list_item", "blockquote"]);

/** What a block says in the words the chat shows. A formula that needs several lines is better known by its source. */
function shownIn({ type, raw, text = "", tokens, items, header = [], rows = [] }: Token): string {
  if (type === "table")
    return [header, ...rows]
      .map((cells) => cells.map((cell) => shownIn({ type: "cell", raw: "", tokens: cell.tokens })).join(" | "))
      .join("\n");
  if (type === "inlineMath" || type === "displayMath") {
    const [line, ...more] = layOut(text, visibleWidth)?.lines ?? [];
    return line === undefined || more.length ? text : line;
  }
  const children = tokens ?? items;
  if (children?.length) return children.map((child) => shownIn(child as Token)).join(STACKS.has(type) ? "\n" : "");
  if (type === "br" || /^<br\b/i.test(raw)) return "\n";
  if (type === "text") return decodeReferences(text);
  return type === "checkbox" || type === "html" ? "" : text;
}

const KINDS: Readonly<Record<string, string>> = {
  blockquote: "Quote",
  code: "Code",
  displayMath: "Formula",
  heading: "Heading",
  html: "HTML",
  list: "List",
  paragraph: "Paragraph",
  table: "Table",
};

const saidBy = (title: string, text: string): Quote | undefined =>
  quoteFrom({ text, source: { kind: "answer", title } });

/** What the user copied, letter for letter: where it is from, nobody knows. */
async function clipboardQuote(): Promise<Quote | undefined> {
  const text = await getNativeClipboard()
    ?.getText()
    .catch(() => undefined);
  return saidBy("a text I copied", text ?? "");
}

/**
 * What can be answered to without a selection, each with a line for it as the chat shows it: the clipboard, and an answer
 * block by block. One that is still written is offered without its last block, of which there is more to come.
 */
export async function passagesToPick(
  answer: { readonly text: string; readonly complete: boolean },
  width: number,
): Promise<{ label: string; quote: Quote }[]> {
  const copied = await clipboardQuote();
  // SAFETY: the tokens of both parsers name the same parts.
  const blocks = markdownReader.lexer(answer.text).slice(0, answer.complete ? undefined : -1) as Token[];
  const shown = blocks.map((block) => shownIn(block) || block.raw);
  const picks = blocks.map((block, index) => {
    const from = shown.slice(0, index).join("").replace(/\s+/g, "").length;
    const source = { kind: "answer", title: "your answer", place: among(shown.join("\n"), from, shown[index]!) };
    // As the model wrote it: nobody marked words of it, so nothing has to be found.
    return {
      kind: KINDS[block.type],
      gist: gistOf(shown[index]!),
      quote: quoteFrom({ text: block.raw.trim(), source }),
    };
  });
  return [{ kind: "Clipboard", gist: gistOf(copied?.text ?? ""), quote: copied }, ...picks]
    .flatMap(({ gist, kind, quote }) => (kind && quote ? [{ line: `${kind} · ${gist}`, quote }] : []))
    .map(({ line, quote }, index) => ({ label: truncateToWidth(`${index + 1}. ${line}`, width, "…"), quote }));
}
