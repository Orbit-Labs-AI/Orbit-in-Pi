import { stripVTControlCharacters } from "node:util";
import {
  getMarkdownTheme,
  type EntryRenderOptions,
  type Theme,
  type ThemeColor,
} from "@earendil-works/pi-coding-agent";
import { Markdown } from "@earendil-works/pi-tui";
import { wrapText } from "../kit/layout/cells.ts";
import { linesOf } from "../text/lines.ts";
import type { Part } from "./card.ts";

export type Palette = Pick<Theme, "fg" | "bold">;

/** Nothing to read in it, such as the upper edge of a table. */
const isBlank = (row: string): boolean => !/[^\s\u2500-\u257f]/.test(stripVTControlCharacters(row));

/** The beginning of a text that fills so many rows, so that a closed card never draws all of it. */
function opening(text: string, rows: number): string {
  const lines = text.split("\n");
  let filled = 0;
  const end = lines.findIndex((line) => !isBlank(line) && ++filled > rows + 1);
  return end < 0 ? text : lines.slice(0, end).join("\n");
}

/** How a card is drawn: in which colors, and whether with its details. */
export class View {
  readonly expanded: boolean;
  readonly #palette: Palette;
  readonly #hint: string;

  constructor(expanded: boolean, palette: Palette, keyHint?: EntryRenderOptions["keyHint"]) {
    this.expanded = expanded;
    this.#palette = palette;
    this.#hint = keyHint ? ` (${keyHint("app.tools.expand", "opens it")})` : "";
  }

  paint(color: ThemeColor, text: string): string {
    return this.#palette.fg(color, text);
  }

  title(text: string): string {
    return this.paint("toolTitle", text);
  }

  name(color: ThemeColor, text: string): string {
    return this.paint(color, this.#palette.bold(text));
  }

  muted(text: string): string {
    return this.paint("muted", text);
  }

  dim(text: string): string {
    return this.paint("dim", text);
  }

  details(...parts: readonly (() => readonly Part[])[]): Part[] {
    return this.expanded ? parts.flatMap((part) => part()) : [];
  }

  block(text: string | readonly string[], color?: ThemeColor, max = Number.POSITIVE_INFINITY): string[] {
    const lines = typeof text === "string" ? linesOf(text) : text;
    const shown = this.expanded ? lines : lines.slice(0, max);
    return [...shown.map((line) => (color ? this.paint(color, line) : line)), ...this.#rest(shown, lines.length)];
  }

  /** What somebody says, as Pi draws an answer: its first rows, and all of it on an open card. */
  words(text: string, max = Number.POSITIVE_INFINITY): Part {
    return (width) => {
      const draw = (said: string): readonly string[] => new Markdown(said, 0, 0, getMarkdownTheme()).render(width);
      if (this.expanded) return draw(text);
      const beginning = opening(text, max);
      const rows = draw(beginning);
      if (rows.length <= max && beginning === text) return rows;
      const shown = rows.slice(0, max);
      while (shown.length > 1 && isBlank(shown.at(-1) ?? "")) shown.pop();
      return [...shown, ...this.remark(`… ${linesOf(text).length} lines in all${this.#hint}`, width)];
    };
  }

  remark(text: string, width: number): string[] {
    return wrapText(text, width).map((row) => this.dim(row));
  }

  json(value: unknown, color: ThemeColor, label = ""): string[] {
    return this.block(`${label}${JSON.stringify(value, null, 2) ?? String(value)}`, color);
  }

  #rest(shown: readonly string[], count: number): string[] {
    const missing = count - shown.length;
    return missing > 0 ? [this.dim(`… ${missing} more lines${this.#hint}`)] : [];
  }
}
