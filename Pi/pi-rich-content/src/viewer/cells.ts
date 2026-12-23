import { getCellDimensions } from "@earendil-works/pi-tui";

/** Terminal rows are about 1.25 times as high as their text, and a page's text is 16 CSS pixels: this makes both equal. */
const CSS_PIXELS_PER_ROW = 20;

const known = (value: number, usual: number): number => (Number.isFinite(value) && value >= 1 ? value : usual);

export function cellPixels(): { cellWidth: number; cellHeight: number } {
  const { widthPx, heightPx } = getCellDimensions();
  return { cellWidth: known(widthPx, 9), cellHeight: known(heightPx, 18) };
}

/** Screen pixels per CSS pixel at which a page's text is as large as the terminal's. */
export function pageScale(): number {
  const scale = Math.round((cellPixels().cellHeight / CSS_PIXELS_PER_ROW) * 20) / 20;
  return Math.max(0.75, Math.min(4, scale));
}
