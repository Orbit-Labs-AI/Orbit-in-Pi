import { visibleWidth } from "@earendil-works/pi-tui";

/** Texts filled up to the width of the widest one, so that what stands behind them lines up. */
export function column(texts: readonly string[], align: "left" | "right" = "left"): string[] {
  const width = Math.max(0, ...texts.map(visibleWidth));
  return texts.map((text) => {
    const gap = " ".repeat(width - visibleWidth(text));
    return align === "left" ? text + gap : gap + text;
  });
}
