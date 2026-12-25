import type { Document } from "./document.ts";
import type { Draft } from "./edits.ts";
import type { Point } from "./inline.ts";

/** What can still become a marker, a heading or a fence typed by hand, and what has become one. */
const PARTIAL = /^(?:[-*_\x60]{1,2}|\+|\d{1,9}[.)]?|#{1,6}|~{1,2})$/;
const OWN = /^(?:\s|>|(?:[-+*]|\d{1,9}[.)]|#{1,6})[ \t]|-{3}|\*{3}|_{3}|`{3}|~{3})/;

/** A place in a draft that is read already. */
export interface Place extends Point {
  readonly draft: Document;
}

/** The marks a new line would begin with: the draft with them, where later items may count on, and without. */
export interface Marker extends Place {
  readonly plain: readonly string[];
}

/** What nobody typed, at the cursor. */
export interface Offer {
  /** Drawn before the cursor, and no text until something is written behind it. */
  readonly marker?: Marker;
  /** Drawn beside the cursor, and no text until a key takes them: the signs that close what is open. */
  readonly closing?: string;
  /** Text by now, unless what is typed behind it turns out to be a marker of its own. */
  readonly taken?: Marker;
  /** Text as well, but typing them steps over them: the braces behind the cursor, whose argument began at `open`. */
  readonly braces?: { readonly rest: string; readonly open: number };
}

/** The draft in which `next` goes behind an offered marker and what was typed there, or takes the place of the marker. */
export function written({ col, draft, line, plain }: Marker, typed: string, next: string): Draft {
  const own = OWN.test(typed + next);
  const text = (own ? "" : (draft.text[line] ?? "").slice(0, col)) + typed;
  return { lines: (own ? plain : draft.text).with(line, text), line, col: text.length };
}

export const mayBecomeMarker = (typed: string): boolean => PARTIAL.test(typed);
