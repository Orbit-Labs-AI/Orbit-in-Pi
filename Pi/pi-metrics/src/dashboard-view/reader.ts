import type { ContextBlockInspection, InspectorSection, TurnInspection } from "../protocol/inspection.ts";
import { cellWidth, field, wrapped } from "./cells.ts";
import { fmtTok } from "./format.ts";
import type { Palette } from "./palette.ts";
import { fold, Scroll } from "./rows.ts";
import { flow } from "./sheet.ts";

const KINDS: Readonly<Record<InspectorSection["kind"], string>> = {
  system: "System",
  harness: "Harness",
  ephemeral: "Hook",
  user: "User",
  thinking: "Thinking",
  assistant: "Assistant",
  tool_call: "Tool call",
  tool_result: "Tool result",
  summary: "Summary",
};

/** What a text is and how long; its kind only where the title does not say it. */
function* sectionLines(
  section: InspectorSection,
  folded: boolean,
  wrap: boolean,
  width: number,
  p: Palette,
): IterableIterator<string> {
  const title = field(section, section.title);
  const says = (word: string): boolean => title.toLowerCase().includes(word.toLowerCase());
  const badge = section.badge ? field(section, section.badge) : "";
  const kind = KINDS[section.kind];
  const left = `${p.muted(fold(true, folded))} ${p.fg(p.bold(title))}  `;
  const remarks = [
    !says(kind) && kind,
    badge && !says(badge) && badge !== kind.toLowerCase() && badge,
    section.tokens !== null && `${fmtTok(section.tokens)} tokens`,
    `${section.rawChars} characters`,
  ];
  const [first = "", ...others] = flow(remarks, width - cellWidth(left), p);
  yield left + first;
  for (const row of others) yield "  " + row;
  if (!folded) for (const line of wrapped(section, width - 2, wrap)) yield `  ${p.fg2(line)}`;
  yield "";
}

type Reading = TurnInspection | ContextBlockInspection | null;

export class Reader {
  readonly #scroll = new Scroll();
  readonly #folded = new Set<string>();
  #wrap = true;
  #layout?: { item: Reading; loading: boolean; width: number; p: Palette; iterator: Iterator<string>; lines: string[] };

  reset() {
    this.#scroll.offset = 0;
  }
  move(key: string) {
    if (key === "end") this.#scroll.offset += 10000;
    else this.#scroll.move(key, 10);
  }
  wrap() {
    this.#wrap = !this.#wrap;
    this.#layout = undefined;
  }
  fold(item: Reading) {
    if (!item || !("sections" in item)) return;
    item.sections.forEach((section, i) => {
      if (!["thinking", "tool_call", "tool_result"].includes(section.kind)) return;
      const id = item.entryId + ":" + i;
      if (this.#folded.has(id)) this.#folded.delete(id);
      else this.#folded.add(id);
    });
    this.#layout = undefined;
  }

  *#lines(item: Reading, loading: boolean, width: number, p: Palette): IterableIterator<string> {
    if (loading) {
      yield p.accent("Reading…");
      return;
    }
    if (!item) {
      yield p.muted("Enter reads what is selected.");
      return;
    }
    if ("blockId" in item) {
      if (item.sourcePath) yield* [p.muted(field(item, item.sourcePath)), ""];
      for (const line of wrapped(item, width, this.#wrap)) yield p.fg2(line);
      return;
    }
    if (!item.sections.length) yield p.muted("It holds no text.");
    for (const [i, section] of item.sections.entries()) {
      const folded = this.#folded.has(item.entryId + ":" + i) !== section.collapsedByDefault;
      yield* sectionLines(section, folded, this.#wrap, width, p);
    }
  }

  // A large tool result may run to thousands of rows. Lay out only as far as the reader scrolls.
  draw(item: Reading, loading: boolean, width: number, rows: number, p: Palette): string[] {
    let layout = this.#layout;
    if (!layout || item !== layout.item || loading !== layout.loading || width !== layout.width || p !== layout.p) {
      layout = { item, loading, width, p, iterator: this.#lines(item, loading, width, p), lines: [] };
      this.#layout = layout;
    }
    while (layout.lines.length < this.#scroll.offset + rows) {
      const next = layout.iterator.next();
      if (next.done) break;
      layout.lines.push(next.value);
    }
    return this.#scroll.window(layout.lines, rows);
  }
}
