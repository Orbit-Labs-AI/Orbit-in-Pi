import type { TuiMouseEvent } from "@earendil-works/pi-tui";
import { formatKey } from "../kit/keys.ts";
import { cellWidth, clip, pad, shorten, wrapWithin } from "../kit/layout/cells.ts";
import { Line, type Act } from "../kit/layout/line.ts";
import { pack } from "../kit/layout/pack.ts";
import { plainLine } from "../kit/text.ts";
import type { ViewerTheme as Theme, ViewHost } from "./display.ts";
import type { Stage, StageButton } from "./stage.ts";

const NOTICE_MS = 4000;
const LONGEST_NOTICE_MS = 15_000;
/** A longer notice stays until it can be read: so long for each character. */
const READING_MS = 60;
/** The title keeps so many cells of a wide bar, or that share of it, before its buttons go behind "More". */
const TITLE_COLUMNS = 14;
const TITLE_SHARE = 0.35;
/** The way out is told in its shortest form where the status would get less than this. */
const STATUS_COLUMNS = 24;
const MORE = "More";
/** Blank cells around the arrows of the gallery, for a finger where they have a row of their own. */
const SLIM = 1;
const WIDE = 2;

/** A button of the title. Those of the highest rank go behind "More" first and together, one without a rank never does. */
export interface Segment extends StageButton {
  readonly rank?: number;
}

export interface Gallery {
  readonly at: number;
  readonly of: number;
  step(by: number): void;
}

/** What the bars say and offer. */
interface Shown {
  readonly title: string;
  readonly segments: readonly Segment[];
  readonly gallery: Gallery | undefined;
  readonly status: string;
  readonly selection?: Line | undefined;
  /** What helps now, from the longest way to say it to the shortest. */
  readonly hints: readonly string[];
  readonly focused: boolean;
  /** Not while a question waits for its answer. */
  more?: (() => void) | undefined;
}

interface Hinted {
  readonly stage: Stage;
  readonly beside: boolean;
  readonly key: string;
  readonly focused: boolean;
  readonly pane: ViewHost["pane"];
  readonly count: number;
}

export function hintsFor({ stage, key, pane, focused, count, beside }: Hinted): string[] {
  if (!focused && (beside || pane)) {
    const toggle = key ? `${formatKey(key)} hide` : "";
    const use = stage.takesKeys ? "Click to type in the page" : "Click to use the keys here";
    return [[use, toggle].filter(Boolean).join(" · "), toggle];
  }
  if (stage.selecting)
    return [stage.hint() || "Space selects · Enter replies · Esc ends selection", "Esc ends selection", "Esc done"];
  const leave = beside || pane ? "Esc back to the chat" : "Esc hide";
  const short = beside || pane ? "Esc back" : "Esc hide";
  const more = `${formatKey(stage.takesKeys ? "f1" : "?")} more`;
  if (stage.takesKeys) return [`Keys go to the page · ${leave} · ${more}`, `${leave} · ${more}`, leave, short];
  const next = count > 1 ? "←/→ next · " : "";
  const rest = `${next}${leave}`;
  return [[stage.hint(), rest, more].filter(Boolean).join(" · "), `${rest} · ${more}`, rest, leave, short];
}

const buttonWidth = (label: string): number => cellWidth(label) + 2;

/** With fewer rows than this a viewer is all stage. */
export const FRAMED = 4;
export const CLOSE = "Close";

/** Close stays at the right edge. Pi needs to release the keyboard on that click, before the viewer can answer. */
export function clickedClose({ button, type, height, y, width, x }: TuiMouseEvent): boolean {
  return button === "left" && type === "click" && height >= FRAMED && y === 0 && x >= width - buttonWidth(CLOSE);
}

/** The cells a status can take beside what always stays: how to get out of here. */
function statusRoom(columns: number, hints: readonly string[]): number {
  const rooms = hints.slice(-2).map((hint) => columns - cellWidth(hint) - 4);
  return Math.max(1, rooms.find((room) => room >= STATUS_COLUMNS) ?? rooms.at(-1) ?? columns);
}

/** The title bar and the footer around a stage. What they leave out or shorten is behind "More". */
export class ViewerBars {
  readonly #theme: () => Theme;
  readonly #changed: () => void;
  /** The rows as they were drawn last, by their place in the viewer. */
  readonly #lines = new Map<number, Line>();
  #pointer: { readonly x: number; readonly y: number } | undefined;
  #notice: { readonly text: string; readonly timer: ReturnType<typeof setTimeout> } | undefined;
  #last = "";

  constructor(theme: () => Theme, changed: () => void) {
    this.#theme = theme;
    this.#changed = changed;
  }

  notice(text: string): void {
    clearTimeout(this.#notice?.timer);
    this.#last = plainLine(text);
    const time = Math.min(LONGEST_NOTICE_MS, Math.max(NOTICE_MS, this.#last.length * READING_MS));
    const timer = setTimeout(() => {
      this.#notice = undefined;
      this.#changed();
    }, time).unref();
    this.#notice = { text: this.#last, timer };
    this.#changed();
  }

  /** What was said last, also after it left the footer. */
  get last(): string {
    return this.#last;
  }

  clearNotice(): void {
    clearTimeout(this.#notice?.timer);
    this.#notice = undefined;
    this.#last = "";
  }

  at(x: number, y: number): Act | undefined {
    return this.#lines.get(y)?.at(x);
  }

  hover(at: { x: number; y: number } | undefined): void {
    const place = at && this.at(at.x, at.y) ? at : undefined;
    if (place?.x === this.#pointer?.x && place?.y === this.#pointer?.y) return;
    this.#pointer = place;
    this.#changed();
  }

  /** The row above the stage and those below it, in a viewer of this size. */
  draw(columns: number, height: number, shown: Shown): { title: string; footer: string[] } {
    const { gallery, segments, status } = shown;
    const name = plainLine(shown.title);
    const fixed = fixedWidth(segments);
    const arrows = gallery ? galleryWidth(gallery, SLIM) : 0;
    const isAbove = columns - fixed - buttonWidth(MORE) - arrows >= TITLE_COLUMNS;
    const said = plainLine(status);
    const room = columns - (isAbove ? arrows : 0);
    const wanted = Math.min(cellWidth(name) + 2, Math.max(TITLE_COLUMNS, Math.floor(columns * TITLE_SHARE)));
    const packing = { width: ({ label }: Segment) => buttonWidth(label), more: () => 0 };
    const { hidden } = pack(segments, room - wanted - (shown.more ? buttonWidth(MORE) : 0), packing);
    const gone = new Set(hidden.map(({ rank }) => rank));
    this.#lines.clear();
    const title = this.#title(columns, name, {
      ...shown,
      gallery: isAbove ? gallery : undefined,
      segments: segments.filter(({ rank }) => !gone.has(rank)),
    });
    const footer = shown.selection
      ? [shown.selection]
      : this.#footer(columns, height, shown, isAbove ? undefined : gallery, said);
    footer.forEach((line, index) => this.#lines.set(height - footer.length + index, line));
    return { title, footer: footer.map(({ text }) => clip(text, columns)) };
  }

  #button(line: Line, y: number, label: string, act: Act, blank = SLIM): void {
    const text = " ".repeat(blank) + label + " ".repeat(blank);
    const from = line.width;
    const { x = -1, y: row = -1 } = this.#pointer ?? {};
    const theme = this.#theme();
    const shown = theme.fg("accent", text);
    line.add(row === y && x >= from && x < from + cellWidth(text) ? theme.inverse(shown) : shown, act);
  }

  #gallery(line: Line, y: number, { at, of, step }: Gallery, blank: number): void {
    this.#button(line, y, "‹", () => step(-1), blank);
    line.add(this.#theme().fg("muted", ` ${at}/${of} `));
    this.#button(line, y, "›", () => step(1), blank);
  }

  #title(columns: number, name: string, { focused, gallery, more, segments }: Shown): string {
    const theme = this.#theme();
    // "More" stands before the buttons that never go there.
    const buttons = [
      ...segments.filter(({ rank }) => rank),
      ...(more && columns >= buttonWidth(MORE) + fixedWidth(segments) ? [{ label: MORE, run: more }] : []),
      ...segments.filter(({ rank }) => !rank),
    ];
    const taken = buttons.reduce(
      (sum, { label }) => sum + buttonWidth(label),
      gallery ? galleryWidth(gallery, SLIM) : 0,
    );
    const room = Math.max(0, columns - taken);
    const line = new Line();
    line.add(theme.fg("text", theme.bold(pad(room > 2 ? ` ${shorten(name, room - 2)}` : "", room))));
    if (gallery) this.#gallery(line, 0, gallery, SLIM);
    for (const { label, run } of buttons) this.#button(line, 0, label, run);
    this.#lines.set(0, line);
    return theme.bg(focused ? "selectedBg" : "toolPendingBg", clip(line.text, columns));
  }

  #footer(columns: number, height: number, { hints }: Shown, gallery: Gallery | undefined, status: string): Line[] {
    const theme = this.#theme();
    const beside = statusRoom(columns, hints);
    const notice = this.#notice?.text ?? "";
    const fits = !gallery && cellWidth(notice) <= beside;
    const line = new Line();
    if (gallery) this.#gallery(line, height - 1, gallery, WIDE);
    else if (notice && fits) line.add(theme.fg("accent", ` ${notice}`));
    else line.add(theme.fg("muted", ` ${shorten(status, beside)}`));
    const hint = hints.find((one) => line.width + cellWidth(one) + 2 <= columns) ?? "";
    if (hint) line.add(" ".repeat(columns - line.width - cellWidth(hint) - 1)).add(theme.fg("dim", hint));
    if (!notice || fits) return [line];
    const rows = wrapWithin(notice, Math.max(1, columns - 2), Math.max(1, Math.floor(height / 3)));
    return [...rows.map((row) => new Line(theme.fg("accent", pad(` ${row}`, columns)))), line];
  }
}

const fixedWidth = (segments: readonly Segment[]): number =>
  segments.reduce((sum, { label, rank }) => sum + (rank ? 0 : buttonWidth(label)), 0);
const galleryWidth = ({ at, of }: Gallery, blank: number): number => `${at}/${of}`.length + 2 + 2 * (1 + 2 * blank);
