/** Where things stand: twelve columns of 50 px, 16 px apart, inside a margin of 32 px. */
const COLUMN = 50;
const GUTTER = 16;

export const PAGE = Object.freeze({ width: 840, margin: 32 });

/** A stretch of the page with every coordinate that something may line up with. */
const stretch = (x, width) => ({ x, width, right: x + width, center: x + width / 2 });

export const column = (start, span = 1) =>
  stretch(PAGE.margin + (start - 1) * (COLUMN + GUTTER), span * (COLUMN + GUTTER) - GUTTER);

/** `count` equal parts of a stretch with `gap` between them. */
export function split({ x, width }, count, gap) {
  const part = (width - gap * (count - 1)) / count;
  return Array.from({ length: count }, (_, index) => stretch(x + index * (part + gap), part));
}

/** The whole width between the margins. */
export const FULL = Object.freeze(column(1, 12));
