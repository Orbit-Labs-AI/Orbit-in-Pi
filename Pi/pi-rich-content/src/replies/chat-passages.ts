import { createHash } from "node:crypto";
import { AssistantMessageComponent, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import { sliceByColumn, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { among } from "../documents/page/among.mjs";
import type { CellPlace } from "../host/selected-rows.ts";
import { LINE_END, Selections, type Selected, type ShownText } from "../host/selections.ts";
import { quoteFrom, type Quote } from "./quote.ts";

/** Where an end of a passage stands: when its message was said, which text of it, which block, and behind how many letters. */
type Place = readonly [said: number, text: number, block: number, offset: number];

const OUTPUT = "the output above";
/** As much of a prompt as tells which one it was. */
const MAX_PROMPT = 60;

// Spaces and line breaks depend on the width of the chat.
const letters = (text: string): string => text.replace(/\s+/g, "");
const signature = (text: string): string => createHash("sha256").update(letters(text)).digest("base64url");
const plain = ({ rows }: ShownText): string[] => rows.map((row) => stripTerminalSequences(row));

function saidAt(message: object | undefined): number | undefined {
  if (!(message instanceof AssistantMessageComponent)) return undefined;
  // SAFETY: Pi may not have assigned an entry ID to a streaming answer yet.
  return (message as unknown as { lastMessage?: { timestamp?: number } }).lastMessage?.timestamp;
}

function promptOf(text: ShownText): string {
  const words = plain(text)
    .join(" ")
    .replace(/\[Reply #\d+\]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const start = [...words].slice(0, MAX_PROMPT).join("");
  return start.length < words.length ? `${start.trimEnd()}…` : words;
}

/** What each text is called to the model: whose words it has, and which answer it is if that is not the last one. */
function namesOf(texts: readonly ShownText[]): Map<ShownText, string> {
  const names = new Map<ShownText, string>();
  const latest = texts.findLast(({ message }) => message instanceof UserMessageComponent);
  let answer = latest ? "an earlier answer of yours" : "your answer";
  for (const text of texts) {
    const { message } = text;
    if (message instanceof UserMessageComponent) {
      const prompt = message === latest?.message ? "" : promptOf(text);
      answer = prompt ? `your answer to “${prompt}”` : "your answer";
      names.set(text, "my message");
    } else names.set(text, message instanceof AssistantMessageComponent ? answer : OUTPUT);
  }
  return names;
}

/** The rows of a text with the block each is in and the letters before it there. */
function* lines(text: ShownText) {
  let block = -1;
  let offset = 0;
  for (const [row, line] of plain(text).entries()) {
    const { length } = letters(line);
    if (length && !offset) block++;
    yield { row, line, block, offset, length };
    offset = length ? offset + length : 0;
  }
}

/** When the answer was said that a passage is from; later than all others if that was not noted. */
export function saidIn({ source: { anchor = "[]" } }: Quote): number {
  const [start] = JSON.parse(anchor) as [Place?];
  return start?.[0] ?? Number.POSITIVE_INFINITY;
}

/** What the user selects in the chat, as passages to answer to. */
export class ChatPassages extends Selections<Quote | undefined> {
  protected capture({ copied, copy, from, to, texts }: Selected): Quote | undefined {
    const start = (text: ShownText): CellPlace => ({ row: text.top, column: 0 });
    const end = (text: ShownText): CellPlace => ({ row: text.top + text.rows.length - 1, column: LINE_END });
    const whole = (text: ShownText): string => copy(start(text), end(text));
    const parts = texts
      .filter((text) => text.top <= to.row && end(text).row >= from.row)
      .map((text) => {
        const [first, last] = [text.top > from.row ? start(text) : from, end(text).row < to.row ? end(text) : to];
        return { text, words: letters(copy(first, last)).length };
      })
      .filter(({ words }) => words > 0);
    const names = namesOf(texts);
    const origins = new Set(parts.map(({ text }) => names.get(text)));
    if (parts.reduce((sum, { words }) => sum + words, 0) < letters(copied).length) origins.add(OUTPUT);
    const title = [...origins].join(" and ");
    const [first, last] = [parts[0]?.text, parts.at(-1)?.text];
    // All that has this name; what programs print has none of its own.
    const scope = origins.size === 1 && title !== OUTPUT ? texts.filter((text) => names.get(text) === title) : [];
    const words = scope.map(whole);
    const place =
      first && scope.length
        ? among(
            words.join("\n"),
            letters([...words.slice(0, scope.indexOf(first)), copy(start(first), from)].join("")).length,
            copied,
          )
        : undefined;
    const ends = [first && this.#placeOf(from, first, texts), last && this.#placeOf(to, last, texts)];
    const anchor = ends.every(Boolean) ? JSON.stringify([...ends, signature(copied)]) : undefined;
    return quoteFrom({ text: copied, source: { kind: "answer", title, place, anchor } });
  }

  /** Selects a passage again where it stands by now; false when it is not there any more. */
  show(anchor: string): boolean {
    const [start, end, signed] = JSON.parse(anchor) as unknown[];
    if (!Array.isArray(start) || !Array.isArray(end)) return false;
    const texts = this.texts();
    // SAFETY: capture wrote the two; where nothing stands at such a place, nothing is selected.
    const from = this.#cellAt(start as unknown as Place, texts, false);
    const to = this.#cellAt(end as unknown as Place, texts, true);
    return !!from && this.select(from, to, (text) => signature(text) === signed);
  }

  #placeOf({ column, row }: CellPlace, text: ShownText, texts: readonly ShownText[]): Place | undefined {
    const said = saidAt(text.message);
    const at = lines(text).find((line) => line.row === row - text.top);
    if (said === undefined || !at) return undefined;
    const before = letters(sliceByColumn(at.line, 0, Math.max(0, column - text.left))).length;
    const siblings = texts.filter(({ message }) => message === text.message);
    return [said, siblings.indexOf(text), at.block, at.offset + before];
  }

  #cellAt([said, index, block, at]: Place, texts: readonly ShownText[], end: boolean): CellPlace | undefined {
    const siblings = texts.filter(({ message }) => saidAt(message) === said);
    const text = siblings[index];
    // Two answers of the same moment cannot be told apart.
    if (!text || siblings.some(({ message }) => message !== text.message)) return undefined;
    const rows = lines(text).filter((line) => line.block === block && line.length > 0);
    const row = rows.find(({ length, offset }) => offset + length > at || (end && offset + length === at));
    if (!row) return undefined;
    let before = "";
    for (const character of row.line) {
      if (letters(before).length === at - row.offset && (end || /\S/.test(character))) break;
      before += character;
    }
    return { row: text.top + row.row, column: text.left + visibleWidth(before) };
  }
}
