interface Shown {
  readonly count: number;
  readonly selected: number;
  /** Rows of the screen. */
  readonly room: number;
  /** Where the window began before. */
  readonly first: number;
  height(index: number): number;
}

/**
 * Which items of a list are on show: whole ones, the selected among them, moved no further than that needs. It asks for
 * the height of no more items than fit.
 */
export function windowOf({ count, selected, room, first, height }: Shown): { first: number; end: number } {
  if (!count) return { first: 0, end: 0 };
  const at = Math.max(0, Math.min(selected, count - 1));
  let from = at;
  let used = height(at);
  while (from > 0 && used + height(from - 1) <= room) used += height(--from);
  // `from` is now the earliest start that still shows the selected item.
  const start = Math.max(from, Math.min(first, at));
  for (let index = from; index < start; index++) used -= height(index);
  let end = at + 1;
  while (end < count && used + height(end) <= room) used += height(end++);
  let begin = start;
  while (end === count && begin > 0 && used + height(begin - 1) <= room) used += height(--begin);
  return { first: begin, end };
}
