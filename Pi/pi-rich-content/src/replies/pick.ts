import { getNativeClipboard, visibleWidth } from "@earendil-works/pi-tui";
import { markdownReader } from "../documents/markdown-parser.ts";
import { among } from "../documents/page/among.mjs";
import type { SessionScope } from "../host/scope.ts";
import { List } from "../kit/layout/list.ts";
import { showPanel } from "../kit/layout/show.ts";
import { decodeReferences } from "../markdown/html.ts";
import type { Token } from "../markdown/layout.ts";
import { layOut } from "../markdown/mathml.ts";
import { gistOf, passageFrom, replyFrom, type Passage, type Reply, type WaitingReply } from "./reply.ts";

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

const saidBy = (title: string, text: string): Passage | undefined =>
  passageFrom({ text, source: { kind: "answer", title } });

/** What the user copied, letter for letter: where it is from, nobody knows. */
async function clipboardQuote(): Promise<Passage | undefined> {
  const text = await getNativeClipboard()
    ?.getText()
    .catch(() => undefined);
  return saidBy("a text I copied", text ?? "");
}

interface Choice {
  readonly label: string;
  readonly original: string;
  readonly reply?: WaitingReply;
  quote?(): Passage | undefined;
}

function choices(text: string, complete: boolean, copied: Passage | undefined): Choice[] {
  // SAFETY: the tokens of both parsers name the same parts.
  const blocks = (markdownReader.lexer(text) as Token[]).slice(0, complete ? undefined : -1);
  const parts = blocks.flatMap((block) => (KINDS[block.type] ? [{ block, shown: shownIn(block) || block.raw }] : []));
  const words = parts.map(({ shown }) => shown).join("\n");
  const letters = words.replace(/\s+/g, "");
  let offset = 0;
  const picks: Choice[] = copied
    ? [{ label: `1. Clipboard · ${gistOf(copied.text)}`, original: copied.text, quote: () => copied }]
    : [];
  for (const { block, shown } of parts) {
    const from = offset;
    offset += shown.replace(/\s+/g, "").length;
    const original = block.raw.trim();
    picks.push({
      label: `${picks.length + 1}. ${KINDS[block.type]} · ${gistOf(shown)}`,
      original,
      quote: () =>
        passageFrom({
          text: original,
          source: { kind: "answer", title: "your answer", place: among(words, from, shown, letters) },
        }),
    });
  }
  return picks;
}

/** Space changes the set without leaving the list. Enter by itself still takes just one part. */
export async function pickReply(
  scope: SessionScope,
  title: string,
  answer: { text: string; complete: boolean },
  replies: readonly WaitingReply[],
): Promise<Reply | undefined> {
  const { text, complete } = answer;
  const copied = await clipboardQuote();
  if (!scope.live) return;
  const items: Choice[] = [
    ...replies.map((reply) => ({
      label: `Change Reply #${reply.id} · ${gistOf(reply.comment || reply.passages[0].text)}`,
      original: [reply.comment, ...reply.passages.map(({ text }) => text)].join("\n\n"),
      reply,
    })),
    ...choices(text, complete, copied),
  ];
  if (!items.length) {
    scope.notify(
      complete
        ? "There is nothing to answer to yet: no answer, and no text in the clipboard."
        : "The answer is still being written. Each of its parts can be picked as soon as the next one begins.",
    );
    return;
  }
  const ticked = new Set<Choice>();
  return showPanel<Reply>(
    scope.ctx.ui,
    (panel) => {
      function take(item: Choice) {
        if (!ticked.size && item.reply) return panel.close(item.reply);
        const taken = replyFrom({ passages: (ticked.size ? [...ticked] : [item]).map((one) => one.quote?.()) });
        if (taken) panel.close(taken);
      }
      return new List<Choice>(panel, {
        title: complete ? title : `${title} · the answer is still being written`,
        items: () => items,
        id: (item) => item.label,
        empty: "No passages",
        find: true,
        columns: [
          // A tick is decoration, not a new value that Enter must wait to see in the next frame.
          {
            head: "",
            cell: (item) => (item.reply ? "↺" : "☐"),
            paint: (label, item) => (ticked.has(item) ? "☑" : label),
          },
          { head: "", cell: (item) => item.label, min: 8, lines: 2 },
        ],
        detail: (item) => ({ title: item.label, body: item.original }),
        choose: { label: "use", run: take },
        actions: (item) => [
          ...(!item || item.reply
            ? []
            : [
                {
                  key: "space",
                  label: ticked.has(item) ? "untick" : "tick",
                  run: () => {
                    if (!ticked.delete(item)) ticked.add(item);
                  },
                },
              ]),
          ...(ticked.size
            ? [{ key: "ctrl+enter", label: `Use ${ticked.size}`, run: () => take(ticked.values().next().value!) }]
            : []),
        ],
      });
    },
    { signal: scope.signal },
  );
}
