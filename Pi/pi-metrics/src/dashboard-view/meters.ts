import type { Look } from "../kit/layout/look.ts";

export const STEPS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"];

/** A line on a thinner one, so that it can be read against its end. What is more than nothing is seen. */
export function barText(part: number, width: number): string {
  const cells = Math.max(1, Math.floor(width));
  const halves = Math.round(Math.max(0, Math.min(1, part || 0)) * cells * 2);
  const line = "━".repeat(Math.floor(halves / 2)) + (halves % 2 || (part > 0 && !halves) ? "╸" : "");
  return line + "─".repeat(cells - line.length);
}

/** What is thick in a line stands out from what is thin. */
export const paintBar = (line: string, look: Look, color: "text" | "accent" | "warning" = "text"): string =>
  line.replace(/─+|[^─]+/g, (part) => look.fg(part.startsWith("─") ? "borderMuted" : color, part));

export const hBar = (part: number, width: number, look: Look): string => paintBar(barText(part, width), look);

export function sparkline(values: readonly (number | null)[], width: number): string {
  const shown = values.slice(-Math.max(1, width));
  const max = Math.max(...shown.map((value) => value ?? 0), 0);
  return shown
    .map((value) => {
      if (value === null) return "·";
      return STEPS[max > 0 ? Math.round((Math.max(0, value) / max) * (STEPS.length - 1)) : 0];
    })
    .join("");
}
