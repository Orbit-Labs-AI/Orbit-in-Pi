export const STEPS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"];
type Paint = (text: string) => string;

/** A line on a thinner one, so that it can be read against its end. What is more than nothing is seen. */
export function hBar(part: number, width: number, fill: Paint, track: Paint): string {
  const cells = Math.max(1, Math.floor(width));
  const halves = Math.round(Math.max(0, Math.min(1, part || 0)) * cells * 2);
  const bar = "━".repeat(Math.floor(halves / 2)) + (halves % 2 || (part > 0 && !halves) ? "╸" : "");
  return fill(bar) + track("─".repeat(cells - bar.length));
}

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
