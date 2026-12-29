import { asString } from "../values.ts";

export const linesOf = (text: string): string[] => text.split(/\r?\n/);

export const joined = (...parts: readonly (string | undefined | false)[]): string => parts.filter(Boolean).join(" ");

/** The beginning of a text; "…" says that it was longer. Never half a character that takes two units. */
export function clipped(text: string, max: number): string {
  if (text.length <= max) return text;
  const kept = text.slice(0, max - 1);
  return `${/[\ud800-\udbff]$/.test(kept) ? kept.slice(0, -1) : kept}…`;
}

/** The beginning of a Markdown text in one line, without its marks. */
export function excerpt(text: string, max = 400): string {
  const start = text.trimStart().slice(0, max * 2);
  return clipped(
    start
      .replace(/^[#>*+\s-]+|\*\*|`+/g, "")
      .replace(/\s+/g, " ")
      .trim(),
    max,
  );
}

export function firstLine(value: unknown, max = 160): string | undefined {
  const line = linesOf((asString(value) ?? "").trimStart())[0]?.trim();
  return line ? clipped(line, max) : undefined;
}
