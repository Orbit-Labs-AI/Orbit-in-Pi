import { pad } from "../kit/layout/cells.ts";
import { Line } from "../kit/layout/line.ts";
import type { Look } from "../kit/layout/look.ts";
import type { TrajectoryPoint } from "../protocol/snapshot.ts";
import type { Mark } from "./colors.ts";
import { fmtTok } from "./format.ts";
import { STEPS } from "./meters.ts";

/** Where the columns begin, behind the numbers of the axis. */
const AXIS = 8;

export const promptOf = ({ cacheRead, freshInput, cacheWrite }: TrajectoryPoint): number =>
  cacheRead + freshInput + cacheWrite;

/** Columns as wide as all steps allow, with a gap between them where there is room for one. */
function columnsFor(steps: number, room: number): { width: number; gap: number } {
  const width = steps ? Math.floor(room / steps) : 1;
  if (width < 3) return { width: Math.max(1, width), gap: 0 };
  return { width: Math.min(width, 6) - 1, gap: 1 };
}

/** The prompts of the steps as columns: below what came from the cache, above it what was sent anew. */
export class Chart {
  /** The steps that fit. They end at the latest, or at the selected one once that is left of them. */
  readonly visible: readonly TrajectoryPoint[];
  readonly #offset: number;
  readonly #cursor: number;
  readonly #width: number;
  readonly #gap: number;
  readonly #max: number;

  constructor(points: readonly TrajectoryPoint[], cursor: number | null, width: number) {
    const room = Math.max(8, width - AXIS - 1);
    const { width: column, gap } = columnsFor(points.length, room);
    const most = Math.max(1, Math.floor((room + gap) / (column + gap)));
    const last = Math.max(0, points.length - 1);
    const selected = cursor === null ? last : Math.min(Math.max(0, cursor), last);
    const end = cursor === null ? points.length : Math.min(points.length, Math.max(most, selected + 1));
    this.#offset = Math.max(0, end - most);
    this.visible = points.slice(this.#offset, end);
    this.#cursor = selected - this.#offset;
    this.#width = column;
    this.#gap = gap;
    this.#max = Math.max(1, ...this.visible.map(promptOf));
  }

  /** Its columns in so many rows, and a row with what happened at each step. Every column can be clicked. */
  draw(rows: number, marks: ReadonlyMap<number, Mark>, look: Look, select: (step: number) => void): Line[] {
    const gap = " ".repeat(this.#gap);
    const height = Math.max(1, rows - 1);
    const pick = (i: number) => (): void => select(this.#offset + i);
    const lines = Array.from({ length: height }, (_, nth) => {
      const row = height - 1 - nth;
      const line = new Line(look.fg("muted", this.#axis(row, height)));
      for (const [i, point] of this.visible.entries()) line.add(this.#cell(i, point, row, height, look) + gap, pick(i));
      return line;
    });
    const signs = new Line(" ".repeat(AXIS));
    for (const [i, point] of this.visible.entries()) {
      const [color, sign] =
        i === this.#cursor ? (["accent", "▲"] as const) : (marks.get(point.stepIndex) ?? ["muted", " "]);
      signs.add(pad(" ".repeat((this.#width - 1) >> 1) + look.fg(color, sign), this.#width) + gap, pick(i));
    }
    return [...lines, signs];
  }

  #axis(row: number, height: number): string {
    const value =
      row === height - 1 ? this.#max : row === Math.floor(height / 2) ? this.#max / 2 : row === 0 ? 0 : null;
    return `${pad(value === null ? "" : fmtTok(value), AXIS - 2, "right")}  `;
  }

  /** A cell shows what fills most of it. Only what is new can fill a part of one: "░" has no lower form. */
  #cell(i: number, point: TrajectoryPoint, row: number, height: number, look: Look): string {
    const part = (tokens: number): number => Math.max(0, Math.min(1, (tokens / this.#max) * height - row));
    const [filled, cached] = [part(promptOf(point)), part(point.cacheRead)];
    const eighths = Math.round(filled * STEPS.length);
    const isNew = filled > 2 * cached && (eighths > 0 || row === 0);
    if (!isNew && (!filled || (row > 0 && filled < 0.5))) return " ".repeat(this.#width);
    const glyph = isNew ? STEPS[Math.max(1, eighths) - 1]! : "░";
    return look.fg(i === this.#cursor ? "accent" : isNew ? "text" : "muted", glyph.repeat(this.#width));
  }
}
