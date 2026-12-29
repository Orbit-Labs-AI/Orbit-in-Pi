interface Ranked {
  /** Goes where there is no room, the highest first. Without one it stays as long as anything does. */
  readonly rank?: number | undefined;
}

interface Packing<T> {
  width(item: T): number;
  /** The width of what stands for so many others, such as `More 3`. */
  more(hidden: number): number;
  /** Cells between two of them. */
  readonly gap?: number;
  /** The rows they may take. */
  readonly rows?: number;
}

interface Packed<T> {
  /** Row by row, in their order. */
  readonly rows: readonly (readonly T[])[];
  /** What has to be reached through "More", which has its place at the end of the last row. */
  readonly hidden: readonly T[];
}

/** Parts of a bar side by side. Where not all fit, those with the highest rank go, of equals the last. */
export function pack<T extends Ranked>(items: readonly T[], room: number, packing: Packing<T>): Packed<T> {
  const { width, more, gap = 0, rows: most = 1 } = packing;
  const all = items.map((item, index) => {
    const cells = width(item);
    return { item, cells, hidden: index > 0 && cells > room };
  });
  const leaving = all.filter((part) => !part.hidden).sort((a, b) => (a.item.rank ?? 0) - (b.item.rank ?? 0));
  for (;;) {
    const shown = all.filter((part) => !part.hidden);
    const widths = shown.map((part) => part.cells);
    if (shown.length < all.length) widths.push(more(all.length - shown.length));
    const rows = flow(widths, room, gap);
    const next = leaving.pop();
    if (rows.length <= most || shown.length <= 1 || !next) {
      const filled = rows.map((row) => row.flatMap((index) => shown[index]?.item ?? []));
      return { rows: filled, hidden: all.filter((part) => part.hidden).map((part) => part.item) };
    }
    next.hidden = true;
  }
}

/** The positions of the widths in each row. */
function flow(widths: readonly number[], room: number, gap: number): number[][] {
  const rows: number[][] = [];
  let used = Infinity;
  for (const [index, width] of widths.entries()) {
    if (used + gap + width <= room) {
      rows.at(-1)?.push(index);
      used += gap + width;
    } else {
      rows.push([index]);
      used = width;
    }
  }
  return rows;
}
