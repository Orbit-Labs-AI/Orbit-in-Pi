import { existsSync } from "node:fs";
import type { FileKind } from "../files/types.ts";

export const KIND_LABELS: Readonly<Record<FileKind, string>> = {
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
const KINDS = new Map(Object.entries(KIND_LABELS).map(([kind, label]) => [label, kind as FileKind]));
const LABEL = Object.values(KIND_LABELS).join("|");
const CHIP = new RegExp(`\\[(${LABEL}) #(\\d+)\\]`, "g");
/** A chip, or the start of a reference line that carries its number: `[PDF #2`. */
const HEAD = new RegExp(`\\[(?:${LABEL}) #\\d+(?=\\]|: )`, "g");
/** A line appended on submit: `[PDF #2: /path/to/report.pdf]`. */
const REFERENCE = new RegExp(`^\\[(${LABEL}) #(\\d+): (.+)\\]$`);
const NOTE = /^\[Attached files stay as they are\b.*\]$/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u;

export interface Chip {
  readonly kind: FileKind;
  readonly id: number;
}
export interface Reference extends Chip {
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

/** An absolute local path: no URL scheme, no UNC or protocol-relative prefix, no control characters. */
function isLocalPath(path: string): boolean {
  if (CONTROL.test(path) || /^(?:[\\/]{2}|[a-z][a-z0-9+.-]*:\/\/)/i.test(path)) return false;
  return path.startsWith("/") || /^[a-z]:[\\/]/i.test(path);
}

/** The lines below a prompt, wherever they stand: Pi joins queued prompts into one text. */
function isAppended(line: string): boolean {
  const [, label = "", , path = ""] = REFERENCE.exec(line) ?? [];
  return NOTE.test(line) || (KINDS.has(label) && isLocalPath(path));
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
  const references = lines.slice(start).flatMap((line): Reference[] => {
    const [, label = "", id, path = ""] = REFERENCE.exec(line) ?? [];
    const kind = KINDS.get(label);
    if (!kind) return [];
    return [{ kind, id: Number(id), path, ...(existsSync(path) ? {} : { missing: true }) }];
  });
  if (start === 0 || lines[start - 1] !== "" || !references.some(({ missing }) => !missing))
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
