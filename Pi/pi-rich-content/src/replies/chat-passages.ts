import { createHash } from "node:crypto";
import { AssistantMessageComponent, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import type { CellPlace, Layout } from "../host/selected-rows.ts";
import { Selections, type Selected, type ShownText } from "../host/selections.ts";
import { replaceChips } from "../kit/prompt.ts";
import { AnswerView, addressOf, saidAt } from "./answer-view.ts";
import { DrawnText, type DrawnLetters, type Spot } from "./drawn-text.ts";
import { endOf, letters, startOf, whichOf } from "./equal-passages.ts";
import { passageFrom, type Passage } from "./reply.ts";

/** Where an end of a passage stands: when its message was said, which text of it, which block, and behind how many letters. */
type Place = readonly [said: number, text: number, ...Spot];
/** The two ends of a passage and what tells whether the same letters stand between them. */
type Anchor = readonly [start: Place, end: Place, signature: string];

/** A passage as it is drawn: its first cell, the one behind its last, and the columns it takes in each row. */
interface DrawnPassage {
  readonly from: CellPlace;
  readonly to: CellPlace;
  readonly spans: readonly DrawnLetters[];
}

const OUTPUT = "the output above";
/** As much of a prompt as tells which one it was. */
const MAX_PROMPT = 60;

const signature = (text: string): string => createHash("sha256").update(letters(text)).digest("base64url");
const plain = ({ rows }: ShownText): string[] => rows.map((row) => stripTerminalSequences(row));

function promptOf(text: ShownText): string {
  const words = replaceChips(plain(text).join(" "), ({ kind }) => (kind === "reply" ? "" : undefined))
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

const isPlace = (value: unknown): value is Place =>
  Array.isArray(value) && value.length === 4 && value.every((part) => typeof part === "number");

/** An anchor comes back from the session, and that of a page looks otherwise. */
function anchorFrom(text = ""): Anchor | ReturnType<typeof addressOf> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!Array.isArray(value)) return undefined;
  if (typeof value[0] === "number") return addressOf(value);
  const [start, end, signed] = value as unknown[];
  return isPlace(start) && isPlace(end) && typeof signed === "string" ? [start, end, signed] : undefined;
}

/** When the answer was said that a passage is from; later than all others if that was not noted. */
export function saidIn({ source: { anchor } }: Passage): number {
  const first = anchorFrom(anchor)?.[0];
  return typeof first === "number" ? first : (first?.[0] ?? Number.POSITIVE_INFINITY);
}

const lettersOf = (spans: readonly DrawnLetters[]): string => spans.map((span) => span.letters).join("");

/** The smallest selection that has all of a passage. In a cell with several lines it also takes from the cells beside. */
function around(spans: readonly DrawnLetters[]): DrawnPassage | undefined {
  const starts = spans.map(({ from, row }) => ({ row, column: from }));
  const ends = spans.map(({ row, to }) => ({ row, column: to }));
  const inOrder = (one: CellPlace, other: CellPlace): number => one.row - other.row || one.column - other.column;
  const [from, to] = [starts.sort(inOrder)[0], ends.sort(inOrder).at(-1)];
  return from && to && { from, to, spans };
}

/** What the user selects in the chat, as passages to answer to. */
export class ChatPassages extends Selections<Passage | undefined> {
  readonly blocks = new AnswerView(this, namesOf);

  protected capture({ copied, copy, from, to, texts }: Selected): Passage | undefined {
    const parts = texts
      .filter((text) => text.top <= to.row && endOf(text).row >= from.row)
      .map((text) => {
        const [first, last] = [text.top > from.row ? startOf(text) : from, endOf(text).row < to.row ? endOf(text) : to];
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
    const place = first && scope.length ? whichOf({ copy }, scope, first, from, copied) : undefined;
    const begins = first && this.#placeOf(first, this.#lettersIn(first, from, to)?.[0], texts);
    const ends = last && this.#placeOf(last, this.#lettersIn(last, from, to)?.[1], texts);
    const spans = begins && ends && this.#spansOf(begins, ends, texts);
    const anchor = spans && JSON.stringify([begins, ends, signature(lettersOf(spans))]);
    const text = this.blocks.selected(from, to, copied);
    return passageFrom({ text, source: { kind: "answer", title, place, anchor } });
  }

  protected locate(passage: Passage | undefined): DrawnPassage | undefined {
    const { anchor } = passage?.source ?? {};
    return anchor === undefined ? undefined : this.find(anchor);
  }

  /** Where a passage stands in the chat as it is drawn, or is about to be; undefined when it is not the same any more. */
  find(anchor: string, layout?: Layout): DrawnPassage | undefined {
    const known = anchorFrom(anchor);
    if (known && known.length === 5) return around(this.blocks.resolve(known, layout) ?? []);
    const spans = known && this.#spansOf(known[0], known[1], this.texts(layout));
    return spans && signature(lettersOf(spans)) === known[2] ? around(spans) : undefined;
  }

  /** Selects a passage again where it stands by now; false when it is not there any more. */
  show(anchor: string): boolean {
    const known = anchorFrom(anchor);
    if (known && known.length === 5) {
      const block = this.find(anchor);
      return !!block && this.select(block.from, block.to, () => true);
    }
    const place = known && around(this.#spansOf(known[0], known[1], this.texts()) ?? []);
    if (!known || !place) return false;
    // Version 0.1.2 signed what Copy gives, which has a formula as it was written.
    const same = signature(lettersOf(place.spans)) === known[2];
    return this.select(place.from, place.to, (text) => same || signature(text) === known[2]);
  }

  #lettersIn(text: ShownText, from: CellPlace, to: CellPlace): readonly [Spot, Spot] | undefined {
    const inside = ({ column, row }: CellPlace): CellPlace => ({ row: row - text.top, column: column - text.left });
    return DrawnText.of(text.rows).selected(inside(from), inside(to));
  }

  #placeOf(text: ShownText, spot: Spot | undefined, texts: readonly ShownText[]): Place | undefined {
    const said = saidAt(text.message);
    const siblings = texts.filter(({ message }) => message === text.message);
    return said === undefined || !spot ? undefined : [said, siblings.indexOf(text), ...spot];
  }

  /** What is drawn from one place to another, in the rows of the chat. */
  #spansOf(start: Place, end: Place, texts: readonly ShownText[]): DrawnLetters[] | undefined {
    const [first, last] = [start, end].map((place) => this.#textAt(place, texts));
    if (first === undefined || last === undefined) return undefined;
    return texts.slice(first, last + 1).flatMap(({ left, rows, top }, index) => {
      const [, , ...from] = start;
      const [, , ...to] = end;
      return DrawnText.of(rows)
        .drawn(index ? undefined : from, first + index === last ? to : undefined)
        .map((span) => ({ ...span, row: span.row + top, from: span.from + left, to: span.to + left }));
    });
  }

  #textAt([said, index]: Place, texts: readonly ShownText[]): number | undefined {
    const siblings = texts.filter(({ message }) => saidAt(message) === said);
    const text = siblings[index];
    // Two answers of the same moment cannot be told apart.
    return text && siblings.every(({ message }) => message === text.message) ? texts.indexOf(text) : undefined;
  }
}
