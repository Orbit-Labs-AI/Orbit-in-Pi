import { existsSync } from "node:fs";
import type { FileKind } from "../files/types.ts";

/** What a chip can stand for: a file, or a passage the user answers to. */
type ChipKind = FileKind | "reply";

const FILE_LABELS: Readonly<Record<FileKind, string>> = {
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
const CHIP = new RegExp(`\\[(${LABEL}) #(\\d+)\\]`, "g");
/** A chip, or the start of a reference line that carries its number: `[PDF #2`. */
const HEAD = new RegExp(`\\[(?:${LABEL}) #\\d+(?=\\]|: )`, "g");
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

export const hasChip = (text: string): boolean => text.includes("[") && chipsIn(text).length > 0;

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
    const chip = numbers.get(`${head}]`);
    return chip ? chipText(chip).slice(0, -1) : head;
  });
}

export interface NumberedAttachments {
  readonly body: string;
  readonly references: readonly Reference[];
  readonly imageIds: readonly number[];
}

/** A saved prompt may predate session numbering. Only real attachments reserve numbers, never mentions in prose. */
export class AttachmentNumbers {
  readonly #taken = new Set<number>();
  #last = 0;

  get last(): number {
    return this.#last;
  }

  assign(body: string, references: readonly Reference[], count: number): NumberedAttachments {
    if (!count && !references.length) return { body, references, imageIds: [] };
    const images = uniqueChips(body).filter(({ kind }) => kind === "image");
    const fresh = images.filter(({ id }) => !this.#taken.has(id));
    const matched = (fresh.length === count ? fresh : images).slice(0, count);
    const numbers = new Map<string, Chip>();
    const take = (chip: Chip): number => {
      const label = chipText(chip);
      const known = numbers.get(label);
      if (known) return known.id;
      const valid = Number.isSafeInteger(chip.id) && chip.id > 0 && chip.id < Number.MAX_SAFE_INTEGER;
      const id = valid && !this.#taken.has(chip.id) ? chip.id : this.#last + 1;
      this.#taken.add(id);
      this.#last = Math.max(this.#last, id);
      numbers.set(label, { kind: chip.kind, id });
      return id;
    };
    for (const chip of [...matched, ...references].sort((a, b) => a.id - b.id)) take(chip);
    const imageIds = matched.map(take);
    while (imageIds.length < count) {
      this.#taken.add(++this.#last);
      imageIds.push(this.#last);
    }
    return {
      body: renumber(body, numbers),
      references: references.map((ref) => ({ ...ref, id: take(ref) })),
      imageIds,
    };
  }
}

/** An absolute local path: no URL scheme, no UNC or protocol-relative prefix, no control characters. */
function isLocalPath(path: string): boolean {
  if (CONTROL.test(path) || /^(?:[\\/]{2}|[a-z][a-z0-9+.-]*:\/\/)/i.test(path)) return false;
  return path.startsWith("/") || /^[a-z]:[\\/]/i.test(path);
}

/** The lines below a prompt, wherever they stand: Pi joins queued prompts into one text. */
function isAppended(line: string): boolean {
  const [, label = "", , path = ""] = REFERENCE.exec(line) ?? [];
  return line === ASIDE_NOTE || NOTE.test(line) || (FILE_KINDS.has(label) && isLocalPath(path));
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

/**
 * Splits a sent message into the text the user typed and what was appended on submit, so the transcript shows chips
 * instead of paths. Lines of that form count only when at least one of them names something that exists: imported text
 * stays visible, so nothing hides behind the name of a file. One whose file is gone is still a reference, \`missing\`.
 */
export function splitReferences(text: string): { body: string; references: Reference[] } {
  const lines = text.split("\n");
  let start = lines.length;
  while (start > 0 && isAppended(lines[start - 1] ?? "")) start--;
  const appended = lines.slice(start);
  const references = appended.flatMap((line): Reference[] => {
    const [, label = "", id, path = ""] = REFERENCE.exec(line) ?? [];
    const kind = FILE_KINDS.get(label);
    if (!kind) return [];
    return [{ kind, id: Number(id), path, ...(existsSync(path) ? {} : { missing: true }) }];
  });
  const ours = appended.length === 1 && appended[0] === ASIDE_NOTE;
  if (start === 0 || lines[start - 1] !== "" || !(ours || references.some(({ missing }) => !missing)))
    return { body: text, references: [] };
  return { body: lines.slice(0, start - 1).join("\n"), references };
}

/** Merges known chips into single segments: the cursor, Backspace, Delete and wrapping treat each as one character. */
export function segmentsWithChips(
  segments: Iterable<Intl.SegmentData>,
  text: string,
  known: (chip: Chip) => boolean,
): Intl.SegmentData[] {
  const plain = [...segments];
  const chips = chipsIn(text).filter(known);
  if (!chips.length) return plain;
  let next = 0;
  return plain.flatMap((segment) => {
    while ((chips[next]?.to ?? Number.POSITIVE_INFINITY) <= segment.index) next++;
    const chip = chips[next];
    if (!chip || segment.index < chip.from) return [segment];
    return segment.index === chip.from
      ? [{ segment: text.slice(chip.from, chip.to), index: chip.from, input: text }]
      : [];
  });
}
