import { isDeepStrictEqual } from "node:util";
import { isRecord } from "../kit/json.ts";
import { MAX_COMMENT_BYTES, type Passage, type Reply } from "../kit/prompt.ts";
import { plainLine, plainText } from "../kit/text.ts";

export { MAX_COMMENT_BYTES, type Passage, type Reply } from "../kit/prompt.ts";
export interface WaitingReply extends Reply {
  readonly id: number;
}

/**
 * What a reply quotes at most. A longer passage loses its middle, which the model finds where the passage is from; several
 * share this, and none gets less than it takes to know it again.
 */
const MAX_QUOTED = 6000;
const MIN_PASSAGE = 160;
const LEFT_OUT = "[… the middle is left out …]";
const MAX_NAME = 200;
/** As much of a passage as one line of a terminal ever shows. */
const MAX_GIST = 300;
/** Lines that only frame others: the fence of code or a formula, and the rule of a table. */
const FRAME = /^\s*(?:(?:`{3,}|~{3,}).*|\$\$|\\[[\]]|\|?(?:\s*:?-{3,}:?\s*\|?)+)\s*$/;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

const oneLine = (text: string): string => plainLine(text).replace(/\s+/g, " ").trim();

/** So much of each passage fits, where the short ones leave what they do not need to the others. */
function limitFor(lengths: readonly number[]): number {
  let left = MAX_QUOTED;
  for (const [i, length] of lengths.toSorted((a, b) => a - b).entries()) {
    const share = Math.floor(left / (lengths.length - i));
    if (length > share) return Math.max(MIN_PASSAGE, share);
    left -= length;
  }
  return MAX_QUOTED;
}

function shortened(text: string, limit: number): string {
  if (text.length <= limit) return text;
  // Room for the words that say what is missing: shortened again, a text stays as it is.
  const kept = limit - Math.max(LEFT_OUT.length + 6, limit / 10);
  const [atStart, atEnd] = [Math.floor((kept * 2) / 3), Math.floor(kept / 3)];
  const segments = graphemes.segment(text);
  let count = 0,
    start = 0;
  for (const { index } of segments) {
    if (count === atStart) start = index;
    if (++count > limit) break;
  }
  if (count <= limit) return text;
  let end = text.length;
  for (let i = 0; i < atEnd; i++) end = segments.containing(end - 1)!.index;
  const first = text.slice(0, start).replace(/\s\S{0,60}$/u, "");
  const last = text.slice(end).replace(/^\S{0,60}\s/u, "");
  return [first.trimEnd(), LEFT_OUT, last.trimStart()].join("\n\n");
}

/** Something that is said to be a passage, once it is known to be one and can be kept, drawn and sent as it is. */
export function passageFrom(value: unknown, limit = MAX_QUOTED): Passage | undefined {
  if (!isRecord(value) || typeof value.text !== "string" || !isRecord(value.source)) return undefined;
  const { anchor = "", kind, path = "", place = "", title } = value.source;
  const text = shortened(plainText(value.text), limit);
  if (!text.trim() || (kind !== "answer" && kind !== "page" && kind !== "document")) return undefined;
  if (typeof title !== "string" || typeof path !== "string" || typeof place !== "string") return undefined;
  if (typeof anchor !== "string") return undefined;
  const name = (said: string): string =>
    oneLine(said)
      .slice(0, MAX_NAME)
      .replace(/[\ud800-\udbff]$/, "");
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
  };
}

/** Whose words they are is said to the model. The user reads it from the other side. */
const TO_USER = [
  ["what you answered in a side conversation", "the side conversation's answer"],
  ["an earlier answer of yours", "an earlier answer"],
  ["your answer", "the answer"],
  ["my message in another chat", "your message in another chat"],
  ["my message", "your message"],
  ["a text I copied", "the text you copied"],
] as const;
const forUser = (title: string): string => TO_USER.reduce((words, [said, heard]) => words.replace(said, heard), title);

/** A passage in one line, without what only frames it. */
export function gistOf(text: string): string {
  const lines = text.split("\n").filter((line) => line.trim() && !FRAME.test(line));
  const gist = oneLine(lines.map((line) => line.replace(/^\s*\|\s*|\s*\|\s*$/g, "")).join(" · ") || text);
  if (gist.length <= MAX_GIST) return gist;
  const end = graphemes.segment(gist).containing(MAX_GIST - 1)!.index;
  return gist.slice(0, end).trimEnd() + "…";
}

/** Where a passage is from and how it begins, for the user. */
export function describePassage({ source: { kind, place, title }, text }: Passage): string {
  const from = kind === "answer" ? forUser(title) : title;
  const omitted = text.includes(LEFT_OUT) ? " · middle omitted" : "";
  return `${from}${place ? `, ${place}` : ""}${omitted} · “${gistOf(text)}”`;
}

function commentOf(value: unknown): string | undefined {
  if (typeof value !== "string" || Buffer.byteLength(value) > MAX_COMMENT_BYTES) return;
  return plainText(value).trim();
}

/** Letters and session entries written before replies could span several passages hold one flat passage. */
export function replyFrom(value: unknown): Reply | undefined {
  if (!isRecord(value)) return;
  const comment = commentOf(value.comment === undefined ? "" : value.comment);
  if (comment === undefined) return;
  const parts: unknown = "passages" in value ? value.passages : [value];
  if (!Array.isArray(parts)) return;
  const limit = limitFor(parts.map((part) => (isRecord(part) && typeof part.text === "string" ? part.text.length : 0)));
  const first = passageFrom(parts[0], limit);
  if (!first) return;
  const passages: [Passage, ...Passage[]] = [first];
  for (let i = 1; i < parts.length; i++) {
    const next = passageFrom(parts[i], limit);
    if (!next) return;
    passages.push(next);
  }
  return { passages, comment };
}

/** A file has the name of its chip, that of a link or the title of an artifact, whichever it was opened by. */
const untitled = ({ source, text }: Passage) => ({ text, source: { ...source, title: "" } });
const areSame = (some: readonly Passage[], others: readonly Passage[]): boolean =>
  isDeepStrictEqual(some.map(untitled), others.map(untitled));

interface Editor {
  list(): readonly WaitingReply[];
  atCursor(): number | undefined;
  add(reply: Reply): boolean;
  change(id: number, comment: string): void;
  remove(id: number): void;
}

type Listener<T> = (value: T) => void;

export class WaitingReplies {
  readonly #editor: Editor;
  readonly #opened = new Set<Listener<WaitingReply>>();
  readonly #changed = new Set<Listener<readonly WaitingReply[]>>();

  constructor(editor: Editor) {
    this.#editor = editor;
  }

  list(): readonly WaitingReply[] {
    return this.#editor.list();
  }

  atCursor(): WaitingReply | undefined {
    const id = this.#editor.atCursor();
    return id === undefined ? undefined : this.list().find((entry) => entry.id === id);
  }

  add(reply: Reply): boolean {
    const comment = commentOf(reply.comment);
    return comment !== undefined && this.#editor.add({ passages: reply.passages, comment });
  }

  change(id: number, comment: string): boolean {
    const words = commentOf(comment);
    if (words === undefined || !this.list().some((item) => item.id === id)) return false;
    this.#editor.change(id, words);
    return true;
  }

  /** A box may outlive the chip it opened, and another chip may have taken its number. */
  save(reply: Reply, id?: number): boolean {
    return id !== undefined && this.#matches(id, reply.passages) ? this.change(id, reply.comment) : this.add(reply);
  }

  remove(id: number, passages?: Reply["passages"]): boolean {
    if (!this.#matches(id, passages)) return false;
    this.#editor.remove(id);
    return true;
  }

  #matches(id: number, passages?: Reply["passages"]): boolean {
    const item = this.list().find((entry) => entry.id === id);
    return !!item && (!passages || areSame(item.passages, passages));
  }

  open(id: number, passages?: Reply["passages"]): boolean {
    if (passages && !this.#matches(id, passages)) return false;
    const reply = this.list().find((item) => item.id === id);
    if (!reply) return false;
    for (const listener of this.#opened) listener(reply);
    return true;
  }

  onOpen(listener: Listener<WaitingReply>): () => void {
    this.#opened.add(listener);
    return () => this.#opened.delete(listener);
  }

  onChange(listener: Listener<readonly WaitingReply[]>): () => void {
    this.#changed.add(listener);
    return () => this.#changed.delete(listener);
  }

  changed(): void {
    const items = this.list();
    for (const listener of this.#changed) listener(items);
  }

  dispose(): void {
    this.#opened.clear();
    this.#changed.clear();
  }
}
