import { cellWidth, shorten } from "../layout/cells.ts";
import type { TrayItem, TraySource } from "./registry.ts";

export interface Cell extends TrayItem {
  readonly text: string;
  /** Includes a hit target one column beyond each end. */
  readonly width: number;
}

/** Its largest unit is enough here, and a server runs for days. */
function age(since: number, now: number): string {
  const minutes = Math.floor((now - since) / 60_000);
  if (minutes < 1) return "";
  if (minutes < 60) return ` ${minutes}m`;
  return minutes < 24 * 60 ? ` ${Math.floor(minutes / 60)}h` : ` ${Math.floor(minutes / 60 / 24)}d`;
}

function cell(item: TrayItem, limit: number, now: number): Cell {
  const label = limit && shorten(item.label, limit);
  const { since, ...rest } = item;
  const showTime = limit >= 6 && since !== undefined;
  const text = item.glyph + (label ? ` ${label}` : "") + (showTime ? age(since, now) : "");
  return { ...(showTime ? item : rest), text, width: cellWidth(text) + 2 };
}

function more(source: TraySource, count: number): Cell {
  const text = `+${count}`;
  return {
    key: `more:${source.rank}`,
    glyph: "",
    tone: "muted",
    label: text,
    text,
    width: text.length + 2,
    open: source.list,
  };
}

/** Reserve a first item and a way into each list, then spend the remaining columns on more items. */
export function layoutTray(input: Iterable<TraySource>, width: number, now: number): Cell[] {
  const sources = [...input].filter(({ items }) => items.length).sort((a, b) => b.rank - a.rank);
  for (const limit of [24, 18, 12, 8, 6, 4, 0]) {
    let free = width;
    const groups = sources.map((source) => {
      const first = cell(source.items[0]!, limit, now);
      const rest = source.items.length > 1 ? more(source, source.items.length - 1) : undefined;
      free -= first.width + (rest?.width ?? 0);
      return { source, shown: [first], rest };
    });
    if (free < 0) continue;
    for (const group of groups) {
      const { source, shown } = group;
      while (limit && group.rest) {
        const next = cell(source.items[shown.length]!, limit, now);
        const count = source.items.length - shown.length - 1;
        const rest = count ? more(source, count) : undefined;
        const cost = next.width + (rest?.width ?? 0) - group.rest.width;
        if (cost > free) break;
        free -= cost;
        group.rest = rest;
        shown.push(next);
      }
    }
    if (limit > 12 && groups.some(({ rest }) => rest)) continue;
    const cells = groups.flatMap(({ shown, rest }) => (rest ? [...shown, rest] : shown));
    // A longer title often fits in the columns left over after the last whole entry.
    for (let index = cells.length - 1; index >= 0 && free && limit && limit < 24; index--) {
      const current = cells[index]!;
      if (!current.glyph || cellWidth(current.label) <= limit) continue;
      const wider = cell(current, Math.min(24, limit + free), now);
      const cost = wider.width - current.width;
      if (cost > free) continue;
      cells[index] = wider;
      free -= cost;
    }
    return cells;
  }
  return [];
}
