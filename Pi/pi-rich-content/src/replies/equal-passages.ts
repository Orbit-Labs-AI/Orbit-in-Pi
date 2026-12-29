import { among } from "../documents/page/among.mjs";
import type { CellPlace } from "../host/selected-rows.ts";
import { LINE_END, type Selections, type ShownText } from "../host/selections.ts";

/** Spaces and line breaks depend on the width of the chat. */
export const letters = (text: string): string => text.replace(/\s+/g, "");
export const startOf = ({ top }: ShownText): CellPlace => ({ row: top, column: 0 });
export const endOf = ({ rows, top }: ShownText): CellPlace => ({ row: top + rows.length - 1, column: LINE_END });

/** Which of the passages that read the same in some texts begins at a place of one of them. */
export function whichOf(
  chat: Pick<Selections, "copy">,
  texts: readonly ShownText[],
  first: ShownText,
  from: CellPlace,
  passage: string,
): string | undefined {
  const words = texts.map((text) => chat.copy(startOf(text), endOf(text)));
  const before = [...words.slice(0, texts.indexOf(first)), chat.copy(startOf(first), from)].join("");
  return among(words.join("\n"), letters(before).length, passage);
}
