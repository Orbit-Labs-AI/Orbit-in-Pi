import type { TrajectoryEvent, TrajectoryPoint } from "../protocol/snapshot.ts";
import { equivalentNote } from "../usage/totals.ts";
import { field, padCells, truncateCells } from "./cells.ts";
import type { DashboardHost, Frame, Hint, Tab, Update } from "./contract.ts";
import { fmtClock, fmtMs, fmtRate, fmtTok, fmtUsd } from "./format.ts";
import { History } from "./history.ts";
import { sparkline, STEPS } from "./meters.ts";
import { cacheLoss, mark, type Mark, type Palette } from "./palette.ts";
import { Line, windowStart, type Row } from "./rows.ts";
import { group, groupWidth, heading, tiles, type Fact } from "./sheet.ts";

const EVENT_MARKS = new Map<string, Mark>([
  ["compaction", ["fg2", "◆"]],
  ["branch_switch", ["fg2", "◆"]],
  ["model_switch", ["fg2", "⇄"]],
  ["retry_http", ["warn", "↻"]],
  ["cache_eviction", ["warn", "✕"]],
  ["cache_miss", ["warn", "✕"]],
  ["abort", ["warn", "!"]],
  ["error", ["warn", "!"]],
]);
/** Where the columns of the chart begin, below the names of the groups. */
const AXIS = 8;
/** What a row of events needs before it tells what happened: the time, its sign and a name. */
const EVENT_NAME = 22;
/** A higher chart would not tell more. */
const TALLEST = 13;

/** Columns as wide as all steps allow, with a gap between them where there is room for one. */
function columnsFor(steps: number, room: number): { width: number; gap: number } {
  const width = steps ? Math.floor(room / steps) : 1;
  if (width < 3) return { width: Math.max(1, width), gap: 0 };
  return { width: Math.min(width, 4) - 1, gap: 1 };
}

interface Chart {
  readonly visible: readonly TrajectoryPoint[];
  readonly offset: number;
  readonly cursor: number;
  readonly width: number;
  readonly gap: number;
  readonly max: number;
  readonly height: number;
}

const promptOf = ({ cacheRead, freshInput, cacheWrite }: TrajectoryPoint): number =>
  cacheRead + freshInput + cacheWrite;

/** The steps that fit. They end at the latest, or at the selected one once that is left of them. */
function layout(points: readonly TrajectoryPoint[], cursor: number | null, cols: number, height: number): Chart {
  const room = Math.max(10, cols - AXIS);
  const { width, gap } = columnsFor(points.length, room);
  const most = Math.max(1, Math.floor((room + gap) / (width + gap)));
  const last = Math.max(0, points.length - 1);
  const selected = cursor === null ? last : Math.min(Math.max(0, cursor), last);
  const end = cursor === null ? points.length : Math.min(points.length, Math.max(most, selected + 1));
  const offset = Math.max(0, end - most);
  const visible = points.slice(offset, end);
  return { visible, offset, cursor: selected - offset, width, gap, max: Math.max(1, ...visible.map(promptOf)), height };
}

/** One row of a column: below what came from the cache, above it what was sent anew. */
function cell({ max, height, width, cursor }: Chart, i: number, point: TrajectoryPoint, row: number, p: Palette) {
  const top = (promptOf(point) / max) * height;
  if (top <= row) return " ".repeat(width);
  const cached = (row + 0.5) / height <= point.cacheRead / max;
  const part = Math.min(1, top - row);
  const full = cached ? "░" : "█";
  const glyph = part >= 0.88 ? full : cached ? "░" : (STEPS[Math.floor(part * 8)] ?? full);
  const paint = i === cursor ? p.accent : cached ? p.muted : p.fg2;
  return paint(glyph.repeat(width));
}

function axisLabel(row: number, { height, max }: Chart): string {
  const value = row === height - 1 ? max : row === Math.floor(height / 2) ? max / 2 : row === 0 ? 0 : undefined;
  return padCells(value === undefined ? "" : fmtTok(value), AXIS - 2, "right") + "  ";
}

function chartLines(
  chart: Chart,
  marks: ReadonlyMap<number, Mark>,
  p: Palette,
  select: (step: number) => void,
): Line[] {
  const gap = " ".repeat(chart.gap);
  const pick = (i: number) => () => select(chart.offset + i);
  const lines: Line[] = [];
  for (let row = chart.height - 1; row >= 0; row--) {
    const line = new Line().add(p.muted(axisLabel(row, chart)));
    for (const [i, point] of chart.visible.entries()) line.add(cell(chart, i, point, row, p) + gap, pick(i));
    lines.push(line);
  }
  const signs = new Line().add(" ".repeat(AXIS));
  for (const [i, point] of chart.visible.entries()) {
    const event = marks.get(point.stepIndex);
    const sign = i === chart.cursor ? p.accent("▲") : event ? mark(p, event) : " ";
    signs.add(padCells(" ".repeat(Math.floor((chart.width - 1) / 2)) + sign, chart.width) + gap, pick(i));
  }
  return [...lines, signs];
}

function stepTiles(point: TrajectoryPoint, steps: number, cols: number, p: Palette): string[] {
  const { cacheRead, freshInput, cacheWrite, output, ttftMs, effTps } = point;
  const model = point.model ? field(point, point.model) : "";
  const cached = [
    `${fmtTok(cacheRead)} cached`,
    freshInput > 0 && `${fmtTok(freshInput)} new`,
    cacheWrite > 0 && `${fmtTok(cacheWrite)} written`,
  ].filter(Boolean);
  const speed = [ttftMs !== null && `TTFT ${fmtMs(ttftMs)}`, effTps !== null && fmtRate(effTps)].filter(Boolean);
  return tiles(
    [
      { name: "Step", value: `${point.stepIndex + 1} of ${steps}`, tone: "accent", remarks: [model] },
      {
        name: "Prompt",
        value: fmtTok(promptOf(point)),
        remarks: [cached.join(", "), cached.slice(0, 2).join(", "), cached[0]],
      },
      { name: "Output", value: fmtTok(output), remarks: [speed.join(", "), speed[0]] },
      {
        name: `Cost${equivalentNote({ cost: point.costUsd, equivalentCost: point.equivalentCost })}`,
        value: fmtUsd(point.costUsd),
        remarks: [cacheLoss(p, point.cacheStatus)],
      },
    ],
    cols,
    p,
  );
}

/** The highest value of each figure, and its course over the steps on display. */
function courses(points: readonly TrajectoryPoint[], cols: number, p: Palette): readonly string[] {
  type Series = readonly [name: string, values: readonly (number | null)[], format: (value: number) => string];
  const series: readonly Series[] = [
    ["Cost", points.map(({ costUsd }) => costUsd), fmtUsd],
    ["TTFT", points.map(({ ttftMs }) => ttftMs), fmtMs],
    ["EFF TPS", points.map(({ effTps }) => effTps), fmtRate],
  ];
  const facts = series.map(([name, values, format]): Fact | false => {
    const known = values.filter((value): value is number => value !== null);
    return (
      known.length > 0 && {
        name,
        value: format(Math.max(...known)),
        remarks: [p.fg2(sparkline(values, Math.max(8, cols - 34)))],
      }
    );
  });
  return group("Per step", facts, cols, p, { value: p.muted("highest") }).rows;
}

export class Trajectory implements Tab {
  readonly label = "Trajectory";
  readonly short = "Trj";
  readonly hints: readonly Hint[] = [
    ["←→", "step"],
    ["Home End", "first and latest"],
    ["↑↓", "events"],
    ["q", "close"],
  ];

  readonly #points: History<"points">;
  readonly #events: History<"events">;
  readonly #marks = new Map<number, Mark>();
  #indexed?: readonly TrajectoryEvent[];
  #seen = 0;
  #cursor: number | null = null;
  #scroll = 0;

  constructor(host: DashboardHost) {
    this.#points = new History(host, "points");
    this.#events = new History(host, "events");
  }

  receive({ snapshot, trim }: Update) {
    const { trajectory, listTotals } = snapshot;
    this.#points.update(trajectory.points, listTotals.points);
    this.#events.update(trajectory.events, listTotals.events);
    if (trim && this.#cursor !== null && !this.#points.reading) this.#cursor = Math.max(0, this.#cursor - trim.points);
    this.#indexEvents(!!trim?.events && !this.#events.reading);
  }

  #indexEvents(trimmed = false) {
    const events = this.#events.items;
    if (this.#indexed !== events || trimmed) {
      this.#marks.clear();
      this.#indexed = events;
      this.#seen = 0;
    }
    // Keep the last marked event per step, not a scan of the whole event log for every repaint.
    for (; this.#seen < events.length; this.#seen++) {
      const event = events[this.#seen];
      if (!event || event.stepIndex === null) continue;
      const mark = EVENT_MARKS.get(event.kind);
      if (mark) this.#marks.set(event.stepIndex, mark);
    }
  }

  #moveStep(key: string) {
    const points = this.#points;
    const last = points.items.length - 1;
    const current = this.#cursor ?? last;
    if (key === "end") {
      points.resume();
      this.#cursor = null;
      return;
    }
    if (key === "home" || (key === "left" && current <= 0)) {
      const target = key === "home" ? 0 : points.first - 1;
      points.go(target, "older", (index) => {
        this.#cursor = index;
      });
    } else if (key === "right" && current >= last && points.reading) {
      points.go(points.last + 1, "newer", (index) => {
        this.#cursor = index;
      });
    } else if (last >= 0) this.#cursor = Math.max(0, Math.min(last, current + (key === "left" ? -1 : 1)));
  }

  #moveEvent(key: string) {
    const events = this.#events;
    const last = events.items.length - 1;
    const older = key === "down" && this.#scroll >= last && events.first > 0;
    const newer = key === "up" && this.#scroll === 0 && events.reading;
    if (older || newer) {
      events.go(older ? events.first - 1 : events.last + 1, older ? "older" : "newer", (index) => {
        this.#scroll = Math.max(0, events.items.length - 1 - index);
        this.#indexEvents();
      });
    } else this.#scroll = Math.max(0, Math.min(last, this.#scroll + (key === "down" ? 1 : -1)));
  }

  press(key: string) {
    if (key === "up" || key === "down") this.#moveEvent(key);
    if (["left", "right", "home", "end"].includes(key)) this.#moveStep(key);
  }

  /** The latest event first, from the one the user scrolled to. */
  #eventRows(cols: number, room: number, p: Palette): string[] {
    const events = this.#events.items;
    if (room < 2 || !events.length) return [];
    const { note } = this.#events;
    const start = windowStart(this.#scroll, events.length, room - 1);
    const part = events.length > room - 1 && `${start + 1} to ${start + room - 1}`;
    // One remark, so that the heading stays in its row and the last event below it in sight.
    const rows = heading("Events", { value: String(events.length), remarks: [note || part] }, cols, p);
    for (let i = events.length - 1 - start; i >= 0 && rows.length < room; i--) {
      const event = events[i];
      if (!event) break;
      const name = `${mark(p, EVENT_MARKS.get(event.kind) ?? ["muted", "•"])} ${p.fg2(field(event, event.label))}`;
      const row = `  ${p.muted(fmtClock(event.timestampMs))}  ${padCells(name, EVENT_NAME)} ${p.muted(field(event, event.detail))}`;
      rows.push(truncateCells(row, cols));
    }
    return rows;
  }

  /** Courses and events, side by side where there is room for both. */
  #below(points: readonly TrajectoryPoint[], cols: number, room: number, p: Palette): string[] {
    const width = groupWidth(cols);
    const left = courses(points, width, p);
    if (width === cols) {
      const rest = this.#eventRows(cols, room - left.length - 1, p);
      if (rest.length > 2) return [...left, "", ...rest];
      const events = this.#eventRows(cols, room, p);
      return events.length ? events : left.slice(0, room);
    }
    const right = this.#eventRows(width, room, p);
    const height = Math.min(room, Math.max(left.length, right.length));
    return Array.from({ length: height }, (_, i) => padCells(left[i] ?? "", cols - width) + (right[i] ?? ""));
  }

  draw({ snap, cols, p, bodyRows }: Frame): Row[] {
    const points = this.#points.items;
    if (!points.length)
      return [
        p.fg(p.bold("No step yet")),
        p.muted("  The prompt of each request appears here, and what of it was cached."),
      ];
    // Figures, heading, axis and blank rows take seven; what stands below needs its heading and a few rows.
    const below = Math.min(8, Math.max(4, this.#events.items.length + 1));
    const height = Math.max(3, Math.min(TALLEST, bodyRows - 7 - below));
    const chart = layout(points, this.#cursor, cols, height);
    const selected = chart.visible[chart.cursor];
    const legend = [`${p.fg2("█")} ${p.muted("sent anew")}`, `${p.muted("░ from the cache")}`, this.#points.note];
    const out: Row[] = [
      ...(selected ? stepTiles(selected, snap.listTotals.points, cols, p) : []),
      "",
      ...heading("Prompt", { remarks: legend }, cols, p),
      ...chartLines(chart, this.#marks, p, (step) => {
        this.#cursor = step;
      }),
    ];
    const room = bodyRows - out.length - 1;
    return room > 2 ? [...out, "", ...this.#below(chart.visible, cols, room, p)] : out;
  }
}
