import { existsSync } from "node:fs";
import {
  appendedTo,
  ASIDE_NOTE,
  chipsIn,
  chipText,
  KIND_LABELS,
  renumber,
  uniqueChips,
  type Chip,
  type Reference,
} from "../kit/prompt.ts";

export {
  ASIDE_NOTE,
  chipsIn,
  chipText,
  copiesNote,
  hasChip,
  KIND_LABELS,
  referenceLine,
  renumber,
  replaceChips,
  uniqueChips,
  withoutReferences,
  type Chip,
  type Reference,
} from "../kit/prompt.ts";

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

/** Imported text stays visible unless at least one of its files exists. */
export function splitReferences(text: string): { body: string; references: Reference[] } {
  const { body, references, tail } = appendedTo(text);
  const checked = references.map((item) => (existsSync(item.path) ? item : { ...item, missing: true }));
  return tail === "\n\n" + ASIDE_NOTE || checked.some((item) => !item.missing)
    ? { body, references: checked }
    : { body: text, references: [] };
}

const UNSEEN = "(?:\\s|\\x1b\\[[\\d;]*m)*";
const HEAD = new RegExp(`(\\[(${Object.values(KIND_LABELS).join("|")}))(${UNSEEN})$`);
const TAIL = new RegExp(`^((?:│|${UNSEEN})*?)(#(\\d+)\\])`);

/**
 * Puts something in place of the two parts of a chip whose words stand in two rows: `[PDF` ends one and `#2]` begins
 * the next.
 */
export function replaceParted(
  row: string,
  next: string,
  replace: (label: string, part: string) => string,
): [string, string] | undefined {
  const [, begins, name, after = ""] = HEAD.exec(row) ?? [];
  const [all = "", before = "", ends, id] = begins ? (TAIL.exec(next) ?? []) : [];
  if (!begins || !ends) return undefined;
  const label = `[${name} #${id}]`;
  return [
    row.slice(0, row.length - after.length - begins.length) + replace(label, begins) + after,
    before + replace(label, ends) + next.slice(all.length),
  ];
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
