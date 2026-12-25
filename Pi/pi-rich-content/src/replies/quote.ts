import { isRecord } from "../kit/json.ts";
import { plainLine, plainText } from "../kit/text.ts";
import { chipsIn, chipText } from "../messages/chips.ts";

/** A passage the user answers to, from an answer, a page or a document. `quoteFrom` makes it, and bounds its size. */
export interface Quote {
  readonly text: string;
  readonly source: {
    readonly kind: "answer" | "page" | "document";
    readonly title: string;
    readonly path?: string;
    readonly place?: string;
    /** How the chat or its page finds the passage again; nobody else can read it. */
    readonly anchor?: string;
  };
  readonly comment?: string;
}

/** One that waits at the prompt, with the number of its chip. */
export interface WaitingQuote extends Quote {
  readonly id: number;
}

type Source = Quote["source"];

/** A longer passage loses its middle, which the model finds where the passage is from. */
const MAX_PASSAGE = 6000;
const KEPT = { start: 3600, end: 1800 };
const LEFT_OUT = "[… the middle is left out …]";
const MAX_NAME = 200;
/** As much of a passage as one line of a terminal ever shows. */
const MAX_GIST = 300;
/** Lines that only frame others: the fence of code or a formula, and the rule of a table. */
const FRAME = /^\s*(?:(?:`{3,}|~{3,}).*|\$\$|\\[[\]]|\|?(?:\s*:?-{3,}:?\s*\|?)+)\s*$/;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

const oneLine = (text: string, limit: number): string =>
  plainLine(text)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, limit)
    .replace(/[\ud800-\udbff]$/, "");

function shortened(text: string): string {
  if (text.length <= MAX_PASSAGE) return text;
  const segments = graphemes.segment(text);
  let count = 0,
    start = 0;
  for (const { index } of segments) {
    if (count === KEPT.start) start = index;
    if (++count > MAX_PASSAGE) break;
  }
  if (count <= MAX_PASSAGE) return text;
  let end = text.length;
  for (let i = 0; i < KEPT.end; i++) end = segments.containing(end - 1)!.index;
  const first = text.slice(0, start).replace(/\s\S{0,60}$/u, "");
  const last = text.slice(end).replace(/^\S{0,60}\s/u, "");
  return [first.trimEnd(), LEFT_OUT, last.trimStart()].join("\n\n");
}

/** Something that is said to be a passage, once it is known to be one and can be kept, drawn and sent as it is. */
export function quoteFrom(value: unknown): Quote | undefined {
  if (!isRecord(value) || typeof value.text !== "string" || !isRecord(value.source)) return undefined;
  const { anchor = "", kind, path = "", place = "", title } = value.source;
  const { comment = "" } = value;
  const text = shortened(plainText(value.text));
  if (!text.trim() || (kind !== "answer" && kind !== "page" && kind !== "document")) return undefined;
  if (typeof title !== "string" || typeof path !== "string" || typeof place !== "string") return undefined;
  if (typeof anchor !== "string" || typeof comment !== "string") return undefined;
  const name = (said: string): string => oneLine(said, MAX_NAME);
  const words = plainText(comment).trim();
  return {
    text,
    source: {
      kind,
      // Its title stands between such marks.
      title: kind === "answer" ? name(title) : name(title).replace(/[“”]/g, '"'),
      ...(path && path === plainLine(path) ? { path } : {}),
      ...(place.trim() ? { place: name(place) } : {}),
      ...(anchor ? { anchor } : {}),
    },
    ...(words ? { comment: words } : {}),
  };
}

/** Whose words they are is said to the model. The user reads it from the other side. */
const TO_USER = [
  ["what you answered in a side conversation", "the side conversation's answer"],
  ["an earlier answer of yours", "an earlier answer"],
  ["your answer", "the answer"],
  ["my message", "your message"],
  ["a text I copied", "the text you copied"],
] as const;
const forUser = (title: string): string => TO_USER.reduce((words, [said, heard]) => words.replace(said, heard), title);

/** A passage in one line, without what only frames it. */
export function gistOf(text: string): string {
  const lines = text.split("\n").filter((line) => line.trim() && !FRAME.test(line));
  return oneLine(lines.map((line) => line.replace(/^\s*\|\s*|\s*\|\s*$/g, "")).join(" · ") || text, MAX_GIST);
}

/** Where a passage is from and how it begins, for the user. */
export function describeQuote({ source: { kind, place, title }, text }: Quote): string {
  const from = kind === "answer" ? forUser(title) : title;
  const omitted = text.includes(LEFT_OUT) ? " · middle omitted" : "";
  return `${from}${place ? `, ${place}` : ""}${omitted} · “${gistOf(text)}”`;
}

function sourceText({ kind, path, place, title }: Source): string {
  const name = kind === "answer" ? title : `${kind === "page" ? "the page " : ""}“${title}”`;
  return `${name}${place ? `, ${place}` : ""}${path ? ` (${path})` : ""}`;
}

/** A passage as the model reads it: its number, where it is from, and the passage as a quotation. */
export function passageText(id: number, { source, text }: Quote): string {
  const lines = text.split("\n").map((line) => (line ? `> ${line}` : ">"));
  return `${chipText({ kind: "reply", id })} to ${sourceText(source)}:\n\n${lines.join("\n")}`;
}

/**
 * A prompt with every passage above the line that answers to it. A line that begins with its chip gives it up to the
 * passage; one that names several, or one in the middle, keeps them as names.
 */
export function withPassages(prompt: string, quotes: ReadonlyMap<number, Quote>): string {
  const told = new Set<number>();
  const lines: string[] = [];
  for (const line of prompt.split("\n")) {
    const chips = chipsIn(line).filter(({ id, kind }) => kind === "reply" && quotes.has(id) && !told.has(id));
    const [first] = chips;
    if (!first) {
      lines.push(line);
      continue;
    }
    if (lines.at(-1)) lines.push("");
    for (const { id } of chips) {
      const quote = quotes.get(id);
      if (quote && !told.has(id)) lines.push(passageText(id, quote), "");
      told.add(id);
    }
    const leads = chips.length === 1 && !line.slice(0, first.from).trim();
    lines.push(leads ? line.slice(first.to).trimStart() : line);
  }
  return lines.join("\n").replace(/\n+$/, "");
}
