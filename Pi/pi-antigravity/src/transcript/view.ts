import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { asString } from "../values.ts";

const MAX_LINES = 120;

export type Palette = Pick<Theme, "fg">;

export const linesOf = (text: string): string[] => text.split(/\r?\n/);

export function firstLine(value: unknown, max = 160): string | undefined {
  const [first = ""] = linesOf(asString(value) ?? "");
  const line = first.trim();
  if (!line) return undefined;
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

export const joined = (...parts: readonly (string | undefined | false)[]): string => parts.filter(Boolean).join(" ");

/** How a card is drawn: in which colors, and whether with its details. */
export class View {
  readonly expanded: boolean;
  readonly #palette: Palette;

  constructor(expanded: boolean, palette: Palette) {
    this.expanded = expanded;
    this.#palette = palette;
  }

  paint(color: ThemeColor, text: string): string {
    return this.#palette.fg(color, text);
  }

  title(text: string): string {
    return this.paint("toolTitle", text);
  }

  muted(text: string): string {
    return this.paint("muted", text);
  }

  dim(text: string): string {
    return this.paint("dim", text);
  }

  /** The details of an expanded card; none on a short one. */
  details(...parts: readonly (() => readonly string[])[]): string[] {
    return this.expanded ? parts.flatMap((part) => part()) : [];
  }

  /** A text of any length: its first lines, and how many more there are. */
  block(text: string | readonly string[], color?: ThemeColor, max = MAX_LINES): string[] {
    const lines = typeof text === "string" ? linesOf(text) : text;
    const shown = lines.slice(0, max).map((line) => (color ? this.paint(color, line) : line));
    const missing = lines.length - shown.length;
    return missing > 0 ? [...shown, this.dim(`… (+${missing} lines)`)] : shown;
  }

  json(value: unknown, color: ThemeColor, label = ""): string[] {
    return this.block(`${label}${JSON.stringify(value, null, 2) ?? String(value)}`, color);
  }
}
