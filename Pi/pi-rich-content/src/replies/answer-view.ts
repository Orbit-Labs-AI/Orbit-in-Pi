import { createHash } from "node:crypto";
import { AssistantMessageComponent } from "@earendil-works/pi-coding-agent";
import type { BlockView, Way } from "../documents/page/block-set.mjs";
import type { CellPlace, Layout } from "../host/selected-rows.ts";
import { LINE_END, type Selections, type ShownText } from "../host/selections.ts";
import { rolesOf } from "../markdown/selection.ts";
import { AnswerParts, rectangle, unwrapped, withoutMark, type Part } from "./answer-parts.ts";
import { nameOf, type BlockName } from "./block-names.ts";
import type { DrawnLetters } from "./drawn-text.ts";
import { letters, whichOf } from "./equal-passages.ts";
import { passageFrom, type Passage } from "./reply.ts";

export interface AnswerBlock {
  readonly index: number;
  readonly text: ShownText;
  readonly part: Part;
}
type Address = readonly [timestamp: number, slot: number, id: string, hash: string, entry: string | undefined];

export function addressOf(value: unknown): Address | undefined {
  if (!Array.isArray(value)) return;
  const [said, slot, id, hash, entry] = value as unknown[];
  if (
    typeof said === "number" &&
    typeof slot === "number" &&
    typeof id === "string" &&
    typeof hash === "string" &&
    (entry == null || typeof entry === "string")
  )
    return [said, slot, id, hash, entry || undefined];
  return;
}

function entryOf(message: object | undefined): string | undefined {
  const id = message && Reflect.get(message, "messageId");
  return typeof id === "string" ? id : undefined;
}

export function saidAt(message: object | undefined): number | undefined {
  if (!(message instanceof AssistantMessageComponent)) return;
  const last: unknown = Reflect.get(message, "lastMessage");
  return last && typeof last === "object" && "timestamp" in last && typeof last.timestamp === "number"
    ? last.timestamp
    : undefined;
}

function hashOf(part: Part): string {
  const hash = createHash("sha256");
  const add = (one: Part): void => {
    if (one.name === "Section") one.children.forEach(add);
    else hash.update(one.raw).update("\0");
  };
  add(part);
  return hash.digest("base64url");
}

function answer(text: ShownText): boolean {
  return text.message instanceof AssistantMessageComponent && !Reflect.get(text.component, "defaultTextStyle");
}

function leaves(part: Part): Part[] {
  return part.children.length ? part.children.flatMap(leaves) : [part];
}

/** A reference belongs to an answer and a path inside it, not the cells in which it happens to stand today. */
export class AnswerView implements BlockView<AnswerBlock, CellPlace> {
  readonly #host: Selections;
  readonly #names: (texts: readonly ShownText[]) => Map<ShownText, string>;
  readonly #blocks = new WeakMap<Part, BlockName>();
  readonly #titles = new WeakMap<readonly ShownText[], Map<ShownText, string>>();
  readonly #answers = new WeakMap<readonly ShownText[], Map<number, ShownText[]>>();
  constructor(host: Selections, names: (texts: readonly ShownText[]) => Map<ShownText, string>) {
    this.#host = host;
    this.#names = names;
  }

  key({ index, part }: AnswerBlock): string {
    return index + ":" + part.id;
  }
  holds(outer: AnswerBlock, inner: AnswerBlock): boolean {
    return (
      outer.text.message === inner.text.message &&
      outer.index === inner.index &&
      (inner.part.id.startsWith(outer.part.id + "/") ||
        !!outer.part.area?.some((row) => row.some((cell) => cell.id === inner.part.id)))
    );
  }

  #hit(point: CellPlace, spot: boolean): AnswerBlock | undefined {
    const texts = this.#host.texts();
    let low = 0,
      high = texts.length;
    while (low < high) {
      const index = (low + high) >>> 1;
      const text = texts[index]!;
      if (point.row < text.top) high = index;
      else if (point.row >= text.top + text.rows.length) low = index + 1;
      else {
        if (!answer(text)) return;
        const part = AnswerParts.of(text).at(point.row - text.top, point.column - text.left, spot);
        return part && { index, text, part };
      }
    }
    return;
  }
  at(point: CellPlace) {
    return this.#hit(point, false);
  }
  spot(point: CellPlace) {
    return this.#hit(point, true);
  }

  first(row: number, count: number): AnswerBlock | undefined {
    for (let i = 0; i < count; i++) {
      const first = this.at({ row: row + i, column: 0 });
      if (first) return first;
    }
    return;
  }

  step(block: AnswerBlock, way: Way): AnswerBlock | undefined {
    const current = this.#current(block);
    if (!current) return;
    const { part, text, index } = current;
    const inside = (next?: Part) => next && { ...current, part: next };
    const { column, parent } = part;
    if (way === "left") return inside(column ? parent?.children[column - 1] : parent);
    if (way === "right") return inside(column === undefined ? part.children[0] : parent?.children[column + 1]);
    const by = way === "up" ? -1 : 1;
    const roots = AnswerParts.of(text).roots;
    for (let node: Part | undefined = part; node; node = node.parent) {
      const siblings: Part[] = node.parent?.children ?? roots;
      const next = siblings[siblings.indexOf(node) + by];
      if (next && node.column === undefined)
        return inside((column === undefined ? undefined : next.children[column]) ?? next);
    }
    const texts = this.#host.texts();
    for (let i = index + by; texts[i]; i += by) {
      const other = texts[i]!;
      if (!answer(other)) continue;
      const next = AnswerParts.of(other).roots.at(by > 0 ? 0 : -1);
      if (next) return { index: i, text: other, part: next };
    }
    return;
  }

  span(from: AnswerBlock, to: AnswerBlock): AnswerBlock[] {
    const texts = this.#host.texts();
    const start = this.#current(from);
    const end = this.#current(to);
    if (!start || !end) return [];
    const area = start.index === end.index && rectangle(start.part, end.part);
    if (area) return [{ ...start, part: area }];
    const out: AnswerBlock[] = [];
    const left = Math.min(start.index, end.index),
      right = Math.max(start.index, end.index);
    const whole = (block: AnswerBlock) => leaves(block.part);
    const a = whole(start),
      b = whole(end);
    for (let index = left; index <= right; index++) {
      const text = texts[index]!;
      if (!answer(text)) continue;
      const all = AnswerParts.of(text).roots.flatMap(leaves);
      const hits = (block: AnswerBlock, parts: Part[]) =>
        block.index === index
          ? [all.indexOf(parts[0]!), all.indexOf(parts.at(-1)!)]
          : [block.index < index ? 0 : all.length - 1];
      const bounds = [...hits(start, a), ...hits(end, b)];
      for (const part of all.slice(Math.min(...bounds), Math.max(...bounds) + 1)) out.push({ index, text, part });
    }
    return out;
  }

  #current(block: AnswerBlock, layout?: Layout): AnswerBlock | undefined {
    const texts = this.#host.texts(layout);
    const text = texts[block.index];
    if (!text || text.message !== block.text.message) return;
    if (text === block.text) return block;
    if (text.rows === block.text.rows) return { ...block, text };
    const part = AnswerParts.of(text).find(block.part.id);
    return part && hashOf(part) === hashOf(block.part) ? { ...block, text, part } : undefined;
  }

  spans(block: AnswerBlock, layout?: Layout): DrawnLetters[] {
    const current = this.#current(block, layout);
    return current ? AnswerParts.of(current.text).spans(current.part, current.text) : [];
  }

  #textsAt(texts: readonly ShownText[], when: number): ShownText[] {
    let byTime = this.#answers.get(texts);
    if (!byTime) {
      byTime = new Map();
      for (const text of texts) {
        const at = saidAt(text.message);
        if (at === undefined || !answer(text)) continue;
        const siblings = byTime.get(at);
        if (siblings) siblings.push(text);
        else byTime.set(at, [text]);
      }
      this.#answers.set(texts, byTime);
    }
    return byTime.get(when) ?? [];
  }

  quote(block: AnswerBlock): Passage | undefined {
    const current = this.#current(block);
    if (!current) return;
    const { text, part } = current;
    const at = saidAt(text.message);
    if (at === undefined) return;
    const texts = this.#host.texts();
    const siblings = this.#textsAt(texts, at).filter((other) => other.message === text.message);
    const slot = siblings.indexOf(text);
    if (slot < 0) return;
    const address: Address = [at, slot, part.id, hashOf(part), entryOf(text.message)];
    const anchor = JSON.stringify(address);
    const names = this.#titles.get(texts) ?? this.#names(texts);
    this.#titles.set(texts, names);
    const title = names.get(text) ?? "your answer";
    const { what, under } = this.#nameOf(current);
    const [start] = this.spans(current);
    const same = texts.filter((other) => names.get(other) === title);
    const drawn = AnswerParts.of(text).words(part, (one) => this.#copy(text, one));
    const other = start && whichOf(this.#host, same, text, { row: start.row, column: start.from }, drawn);
    const place = [under ? `${what} under “${under}”` : what, other].filter(Boolean).join(", ");
    return passageFrom({ text: this.words(current), source: { kind: "answer", title, place, anchor } });
  }

  #nameOf(block: AnswerBlock): BlockName {
    let name = this.#blocks.get(block.part);
    if (!name) this.#blocks.set(block.part, (name = nameOf(block.part, (part) => this.words({ ...block, part }))));
    return name;
  }

  name(block: AnswerBlock): string {
    const { what, under } = this.#nameOf(block);
    return under ? `${under} · ${what}` : what;
  }

  /** Whether there is anything to choose. */
  get isEmpty(): boolean {
    return !this.#host.texts().some((text) => answer(text) && AnswerParts.of(text).roots.length > 0);
  }

  words(block: AnswerBlock): string {
    const current = this.#current(block);
    if (!current) return "";
    const { text, part } = current;
    return AnswerParts.of(text).words(part, (one) => withoutMark(one, unwrapped(text, one, this.#copy(text, one))));
  }

  #copy(text: ShownText, { first, last }: Part): string {
    return this.#host.copy(
      { row: text.top + first, column: text.left + Number(Reflect.get(text.component, "paddingX") ?? 0) },
      { row: text.top + last, column: LINE_END },
    );
  }

  /** A drag inside one block takes a slice of the same words as Select. Pi's clipboard still gets the drawn rows. */
  selected(from: CellPlace, to: CellPlace, copied: string): string {
    if (!copied.includes("\n")) return copied;
    const block = this.spot(from);
    if (!block || !block.part.blocks || to.row > block.text.top + block.part.last) return copied;
    const { text, part } = block;
    const roles = rolesOf(text.rows);
    for (let row = from.row - text.top; row <= to.row - text.top; row++)
      if (roles[row]?.some(({ kind }) => kind === "code" || kind === "table")) return copied;
    const rows = this.#copy(text, part);
    const words = unwrapped(text, part, rows);
    if (words === rows) return copied;
    const start = { row: text.top + part.first, column: text.left };
    let at = 0;
    const advance = (count: number): number => {
      while (count && at < words.length) if (!/\s/.test(words[at++]!)) count--;
      return at;
    };
    const chosen = letters(copied);
    const first = advance(letters(this.#host.copy(start, from)).length);
    const slice = words.slice(first, advance(chosen.length)).trimStart();
    return letters(slice) === chosen ? slice : copied;
  }

  resolve([at, slot, id, hash, entry]: Address, layout?: Layout): DrawnLetters[] | undefined {
    const texts = this.#host.texts(layout);
    const siblings = this.#textsAt(texts, at).filter((text) => !entry || entryOf(text.message) === entry);
    const text = siblings[slot];
    if (!text || !siblings.every((other) => other.message === text.message)) return;
    const parts = AnswerParts.of(text);
    const part = parts.find(id);
    return part && hashOf(part) === hash ? parts.spans(part, text) : undefined;
  }
}
