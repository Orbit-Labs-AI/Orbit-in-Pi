import { plainLine } from "../kit/text.ts";
import type { Part } from "./answer-parts.ts";

/** What a block of an answer is, and the heading it stands under: in the words a page uses for its blocks. */
export interface BlockName {
  readonly what: string;
  readonly under: string;
}
/** What one reads in a part of the answer. */
type Words = (part: Part) => string;

/** As much of a title as one takes in at a glance. */
const MAX_TITLE = 60;
const KINDS: Readonly<Record<string, string>> = { Quote: "quotation" };

function titleIn(words: string): string {
  const line = [...plainLine(words).replace(/\s+/g, " ").trim().replace(/[“”]/g, '"')];
  return line.length > MAX_TITLE ? `${line.slice(0, MAX_TITLE).join("").trimEnd()}…` : line.join("");
}
const titled = (kind: string, title: string): string => (title ? `${kind} “${title}”` : kind);
const range = (from: string, to: string): string => (from === to ? `“${from}”` : `“${from}”–“${to}”`);

/** The titles of the column and of the row a cell is in, without its own words. */
function titlesOf(cell: Part, words: Words): { column: string; row: string } {
  const row = cell.parent!;
  const titles = row.parent?.children[0];
  const other = (part: Part | undefined): string => (part && part !== cell ? titleIn(words(part)) : "");
  return { column: other(titles?.children[cell.column!]), row: other(row.children[0]) };
}

function whatIs(part: Part, words: Words): string {
  if (part.area) {
    const [first, last] = [part.area[0]![0]!, part.area.at(-1)!.at(-1)!];
    const { children: titles } = part.parent!.children[0]!;
    const column = ({ column }: Part): string => titleIn(words(titles[column!]!));
    const row = ({ parent }: Part): string => titleIn(words(parent!.children[0]!));
    return `cells ${range(column(first), column(last))} of ${range(row(first), row(last))}`;
  }
  if (part.column !== undefined) {
    const { column, row } = titlesOf(part, words);
    if (part.parent === part.parent?.parent?.children[0]) return "column title";
    return column && row ? `cell “${column}” of “${row}”` : titled("cell", column || row);
  }
  const [first] = part.children;
  if (part.parent?.name === "Table") return titled("row", first ? titleIn(words(first)) : "");
  if (part.name === "Heading") return titled("heading", titleIn(words(part)));
  if (part.name === "Section") return titled("section", first ? titleIn(words(first)) : "");
  const [kind = "", language] = part.name.split(" · ");
  return (KINDS[kind] ?? kind.toLowerCase()) + (language ? ` (${language})` : "");
}

export function nameOf(part: Part, words: Words): BlockName {
  let around = part.parent;
  while (around && around.name !== "Section") around = around.parent;
  const heading = around?.children[0];
  // A section begins with its own heading, which stands under the one above.
  const above = heading === part ? around?.parent?.children[0] : heading;
  return { what: whatIs(part, words), under: above ? titleIn(words(above)) : "" };
}
