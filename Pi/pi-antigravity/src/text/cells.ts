import { cellWidth, clip } from "../kit/layout/cells.ts";

/** Prose in one row, which may lose its end; of a name the kit's `shorten` keeps the end too. It may be styled. */
export function ending(text: string, width: number): string {
  return cellWidth(text) <= width ? text : `${clip(text, width - 1).trimEnd()}…`;
}
