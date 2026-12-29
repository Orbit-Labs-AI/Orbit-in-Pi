import type { ExtensionAPI, ExtensionContext, InputEvent, InputEventResult } from "@earendil-works/pi-coding-agent";
import { isRecord } from "./json.ts";

export type FileKind = keyof typeof FILE_LABELS;

/** What a chip can stand for: a file, or a passage the user answers to. */
type ChipKind = FileKind | "reply";

const FILE_LABELS = {
  image: "Image",
  pdf: "PDF",
  word: "Word",
  sheet: "Sheet",
  slides: "Slides",
  archive: "Archive",
  audio: "Audio",
  video: "Video",
  folder: "Folder",
  file: "File",
};
export const KIND_LABELS: Readonly<Record<ChipKind, string>> = { ...FILE_LABELS, reply: "Reply" };
const kindsOf = <Kind extends string>(labels: Readonly<Record<Kind, string>>): ReadonlyMap<string, Kind> =>
  new Map(Object.entries<string>(labels).map(([kind, label]) => [label, kind as Kind]));
const KINDS = kindsOf(KIND_LABELS);
const FILE_KINDS = kindsOf(FILE_LABELS);
const LABEL = [...KINDS.keys()].join("|");
export const CHIP = new RegExp(`\\[(${LABEL}) ?#(\\d+)\\]`, "g");
const HAS_CHIP = new RegExp(CHIP.source);
/** A chip, or the start of a reference line that carries its number: `[PDF #2`. */
const HEAD = new RegExp(`\\[(?:${LABEL}) ?#\\d+(?=\\]|: )`, "g");
/** A line appended on submit: `[PDF #2: /path/to/report.pdf]`. */
const REFERENCE = new RegExp(`^\\[(${[...FILE_KINDS.keys()].join("|")}) #(\\d+): (.+)\\]$`);
const NOTE = /^\[Attached files stay as they are\b.*\]$/;
/** Below the first prompt of a side conversation: its model would else go on with the work it finds above. */
export const ASIDE_NOTE =
  "[This is a side conversation. What stands above belongs to the main one, which goes on without it: answer only what is asked here, and change no files unless asked to.]";
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u;

export interface Chip {
  readonly kind: ChipKind;
  readonly id: number;
}
export interface Reference extends Chip {
  readonly kind: FileKind;
  readonly path: string;
  /** Nothing is at the path any more. */
  readonly missing?: boolean;
}

export const chipText = ({ kind, id }: Chip): string => `[${KIND_LABELS[kind]} #${id}]`;
export const referenceLine = ({ id, kind, path }: Reference): string =>
  `${chipText({ id, kind }).slice(0, -1)}: ${path}]`;
export const copiesNote = (folder: string): string =>
  `[Attached files stay as they are. Edit or convert an attached document, or a file from outside this project, in a working copy in ${folder}. Edit text and source files of this project in place.]`;

export function chipsIn(text: string): (Chip & { readonly from: number; readonly to: number })[] {
  return [...text.matchAll(CHIP)].map(([chip, label = "", id], index, all) => {
    const from = all[index]?.index ?? 0;
    return { kind: KINDS.get(label) ?? "file", id: Number(id), from, to: from + chip.length };
  });
}

export const hasChip = (text: string): boolean => text.includes("[") && HAS_CHIP.test(text);

export function uniqueChips(text: string): Chip[] {
  return [...new Map(chipsIn(text).map(({ kind, id }) => [chipText({ kind, id }), { kind, id }])).values()];
}

/** Puts something in place of the chips; what `replace` leaves undefined stays. */
export function replaceChips(text: string, replace: (chip: Chip, shown: string) => string | undefined): string {
  if (!text.includes("[")) return text;
  return text.replace(CHIP, (shown: string, label: string, id: string) => {
    const kind = KINDS.get(label);
    return (kind && replace({ kind, id: Number(id) }, shown)) ?? shown;
  });
}

export function renumber(text: string, numbers: ReadonlyMap<string, Chip>): string {
  return text.replace(HEAD, (head) => {
    const chip = numbers.get(`${head.replace(/ ?#/, " #")}]`);
    return chip ? chipText(chip).slice(0, -1) : head;
  });
}

/** An absolute local path: no URL scheme, no UNC or protocol-relative prefix, no control characters. */
function isLocalPath(path: string): boolean {
  if (CONTROL.test(path) || /^(?:[\\/]{2}|[a-z][a-z0-9+.-]*:\/\/)/i.test(path)) return false;
  return path.startsWith("/") || /^[a-z]:[\\/]/i.test(path);
}

function referenceOf(line: string): Reference | undefined {
  const [, label = "", id, path = ""] = REFERENCE.exec(line) ?? [];
  const kind = FILE_KINDS.get(label);
  return kind && isLocalPath(path) ? { kind, id: Number(id), path } : undefined;
}

export function appendedTo(text: string): { body: string; references: Reference[]; tail: string } {
  const references: Reference[] = [];
  let end = text.length;
  while (end > 0) {
    const at = text.lastIndexOf("\n", end - 1);
    const line = text.slice(at + 1, end);
    const reference = referenceOf(line);
    if (reference) references.push(reference);
    else if (line !== ASIDE_NOTE && !NOTE.test(line)) break;
    end = at;
  }
  if (end <= 0 || end === text.length || text[end - 1] !== "\n") return { body: text, references: [], tail: "" };
  return { body: text.slice(0, end - 1), references: references.reverse(), tail: text.slice(end - 1) };
}

/** A text without the lines appended for these attachments, which are made anew on submit. */
export function withoutReferences(text: string, references: readonly Reference[]): string {
  const known = new Set(references.map(referenceLine));
  const lines = text.split("\n");
  const own = lines.filter((line) => !known.has(line) && !NOTE.test(line));
  if (own.length === lines.length) return text;
  return own
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trimEnd();
}

export const MAX_COMMENT_BYTES = 128 * 1024;

export interface Passage {
  readonly text: string;
  readonly source: {
    readonly kind: "answer" | "page" | "document";
    readonly title: string;
    readonly path?: string;
    readonly place?: string;
    readonly anchor?: string;
  };
}

export interface Reply {
  readonly passages: readonly [Passage, ...Passage[]];
  readonly comment: string;
}

const replyChip = (id: number): string => chipText({ id, kind: "reply" });

function sourceText({ kind, path, place, title }: Passage["source"]): string {
  const name = kind === "answer" ? title : `${kind === "page" ? "the page " : ""}“${title}”`;
  return `${name}${place ? `, ${place}` : ""}${path ? ` (${path})` : ""}`;
}

const quoted = (text: string): string =>
  text
    .split("\n")
    .map((line) => (line ? `> ${line}` : ">"))
    .join("\n");

export function replyHead(id: number, { passages }: Pick<Reply, "passages">): string {
  const lead = replyChip(id) + " to ";
  const first = passages[0];
  if (!first) throw new Error("A reply needs a passage.");
  if (passages.length === 1) return lead + sourceText(first.source) + ":\n\n" + quoted(first.text);
  const { kind, title, path } = first.source;
  const same = passages.every(({ source }) => source.kind === kind && source.title === title && source.path === path);
  const parts = passages.map(({ source, text }, index) => {
    const place = same ? source.place : sourceText(source);
    return `${index + 1}.${place ? " " + place : ""}:\n\n${quoted(text)}`;
  });
  return (
    lead +
    passages.length +
    " passages" +
    (same ? " of " + sourceText({ kind, title, path }) : "") +
    ":\n\n" +
    parts.join("\n\n")
  );
}

/** The command or skill, if any, stays first. A prompt of reply chips alone needs no preamble. */
export function withReplies(prompt: string, replies: ReadonlyMap<number, Reply>): string {
  const blocks = new Map<number, string>();
  const rest = replaceChips(prompt, ({ kind, id }) => {
    const reply = kind === "reply" && replies.get(id);
    if (!reply) return;
    if (!blocks.has(id)) blocks.set(id, [replyHead(id, reply), reply.comment].filter(Boolean).join("\n\n"));
    return "";
  });
  return [rest.trim() && prompt.trim(), ...blocks.values()].filter(Boolean).join("\n\n");
}

/** Match each saved quotation exactly. Comments and the words before the quotations may have been translated. */
export function takeApart(text: string, known: ReadonlyMap<number, Pick<Reply, "passages">>) {
  const parts = [];
  for (const [id, reply] of known) {
    const head = replyHead(id, reply);
    const from = text.indexOf(head);
    if (from < 0 || (from && text[from - 1] !== "\n")) return;
    const end = from + head.length;
    if (end < text.length && text[end] !== "\n") return;
    parts.push({ id, from, end, passages: reply.passages });
  }
  parts.sort((a, b) => a.from - b.from);
  if (!parts.length) return;
  const words = text.slice(0, parts[0]?.from).trim();
  const named = new Set(
    chipsIn(words)
      .filter((chip) => chip.kind === "reply")
      .map((chip) => chip.id),
  );
  const prompt = [words];
  const replies = new Map<number, Reply>();
  for (const [i, { id, end, passages }] of parts.entries()) {
    const next = parts[i + 1]?.from;
    if (next !== undefined && next < end) return;
    if (!named.has(id)) prompt.push(replyChip(id));
    replies.set(id, { passages, comment: text.slice(end, next).trim() });
  }
  return { prompt: prompt.filter(Boolean).join(" "), replies };
}

const REPLY = /^\[Reply ?#(\d+)\] to (.+):$/;
const QUOTE = /^>(?: |$)/;

export function hasReplyHead(text: string): boolean {
  if (!text.includes("[Reply")) return false;
  const lines = text.split("\n");
  return lines.some((line, i) => {
    const source = REPLY.exec(line)?.[2];
    return source !== undefined && headEnd(lines, i, source) !== undefined;
  });
}

function headEnd(lines: string[], start: number, source: string): number | undefined {
  let at = start + 2;
  const many = /^(\d+) passages(?: of .+)?$/.exec(source);
  const count = many ? Number(many[1]) : 1;
  if (!count || lines[start + 1] !== "") return;
  for (let i = 1; i <= count; i++) {
    if (many) {
      if (!lines[at]?.startsWith(i + ".") || !lines[at]?.endsWith(":") || lines[at + 1] !== "") return;
      at += 2;
    }
    if (!QUOTE.test(lines[at] ?? "")) return;
    do at++;
    while (QUOTE.test(lines[at] ?? ""));
    if (i < count && lines[at++] !== "") return;
  }
  return at;
}

interface Unfolded {
  readonly typed: string;
  /** Where in `typed` a chip stands for its quotation, not for a mention of it in a sentence. */
  readonly quotations: readonly number[];
  restore(words: string, instruction?: string): string;
}

/** Keep one ordinary chip at each quotation. Its occurrence distinguishes it from mentions of it in prose. */
export function unfold(text: string): Unfolded {
  const { body, tail } = appendedTo(text);
  const heads = new Map<number, { chip: string; head: string }>();
  const words: string[] = [];
  const quotations: number[] = [];
  let length = 0;
  const say = (line: string): void => {
    words.push(line);
    length += line.length + 1;
  };
  if (body.includes("[Reply")) {
    const lines = body.split("\n");
    let index = 0;
    for (let i = 0; i < lines.length;) {
      const line = lines[i] ?? "";
      const match = REPLY.exec(line);
      const end = match && headEnd(lines, i, match[2] ?? "");
      if (!match || !end) {
        say(line);
        index += chipsIn(line).length;
        i++;
        continue;
      }
      const chip = replyChip(Number(match[1]));
      const head = lines.slice(i, end).join("\n");
      heads.set(index++, { chip, head });
      quotations.push(length);
      i = end;
      if (lines[i] === "" && lines[i + 1] && !REPLY.test(lines[i + 1] ?? "")) {
        const first = lines[i + 1] ?? "";
        say(chip + " " + first);
        index += chipsIn(first).length;
        i += 2;
      } else say(chip);
    }
  }
  const typed = heads.size ? words.join("\n") : body;
  return {
    typed,
    quotations,
    restore(translation, instruction) {
      let restored = translation;
      if (heads.size) {
        let index = 0,
          found = 0,
          last = 0;
        const result: string[] = [];
        for (const chip of chipsIn(translation)) {
          const part = heads.get(index++);
          if (!part || translation.slice(chip.from, chip.to) !== part.chip) continue;
          if (
            (chip.from && translation[chip.from - 1] !== "\n") ||
            (chip.to < translation.length && ![" ", "\n"].includes(translation.charAt(chip.to)))
          )
            break;
          found++;
          result.push(translation.slice(last, chip.from), part.head);
          last = chip.to;
          if (translation[last] === " ") {
            result.push("\n\n");
            last++;
          }
        }
        if (found !== heads.size) throw new Error("The translation changed a reply chip.");
        restored = result.join("") + translation.slice(last);
      }
      return restored + (instruction ? "\n\n" + instruction : "") + tail;
    },
  };
}

type Host = Pick<ExtensionAPI, "on" | "events">;
type Result = InputEventResult | undefined;
type Stage = (event: InputEvent, ctx: ExtensionContext) => Result | Promise<Result>;
const EXPAND = "orbit.prompt.expand";
const TRANSLATE = "orbit.prompt.translate";

export interface PromptRun {
  finished?(translation: Result): void;
}

/** Pi loads independent packages in either order. Ask on the session bus, not through a shared module instance. */
export function onPromptExpand(
  pi: Host,
  expand: (event: InputEvent, ctx: ExtensionContext, run: PromptRun) => ReturnType<Stage>,
): void {
  pi.events.on(EXPAND, (announce) => {
    if (typeof announce === "function") announce();
  });
  let expandedBefore = Promise.resolve();
  pi.on("input", async (event, ctx) => {
    // Pictures can finish out of order. Start translation in submission order without serializing compression.
    const before = expandedBefore;
    const turn = Promise.withResolvers<void>();
    expandedBefore = turn.promise;
    const run: PromptRun = {};
    let next: Result;
    try {
      let own: Result;
      try {
        own = await expand(event, ctx, run);
      } finally {
        await before;
        turn.resolve();
      }
      if (own?.action === "handled") return own;
      const expanded =
        own?.action === "transform" ? { ...event, text: own.text, images: own.images ?? event.images } : event;
      let translate: Stage | undefined;
      pi.events.emit(TRANSLATE, (stage: Stage) => {
        translate = stage;
      });
      next = await translate?.(expanded, ctx);
      if (!next || next.action === "continue") return own;
      return next.action === "transform" ? { ...next, images: next.images ?? expanded.images } : next;
    } finally {
      run.finished?.(next);
    }
  });
}

export function hasExpander(pi: Pick<Host, "events">): boolean {
  let expanding = false;
  pi.events.emit(EXPAND, () => {
    expanding = true;
  });
  return expanding;
}

export function onPromptExpanded(pi: Host, translate: Stage): void {
  pi.events.on(TRANSLATE, (register) => {
    if (typeof register === "function") register(translate);
  });
  pi.on("input", (event, ctx) => (hasExpander(pi) ? undefined : translate(event, ctx)));
}

export const TRANSLATED = "prompt-translation";

type Entry = { type: string; customType?: string; data?: unknown };
interface Translation {
  readonly original: string;
  readonly instruction?: string;
}

export function translationsIn(entries: readonly Entry[]): Map<string, Translation> {
  const byMessage = new Map<string, Translation>();
  for (const { type, customType, data } of entries) {
    if (type !== "custom" || customType !== TRANSLATED || !isRecord(data)) continue;
    const { userMessageId, original, translated, submitted, languageInstruction } = data;
    if (typeof userMessageId !== "string" || typeof original !== "string") continue;
    const note =
      languageInstruction === true &&
      typeof submitted === "string" &&
      typeof translated === "string" &&
      submitted.startsWith(translated + "\n\n")
        ? submitted.slice(translated.length + 2)
        : undefined;
    byMessage.set(userMessageId, { original, ...(note ? { instruction: note } : {}) });
  }
  return byMessage;
}

export function typedFor(entries: readonly Entry[], messageId: string): string | undefined {
  return translationsIn(entries).get(messageId)?.original;
}
