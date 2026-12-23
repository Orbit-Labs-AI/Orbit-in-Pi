import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { plainLine } from "../kit/text.ts";
import type { StageQuestion } from "./stage.ts";

const NOTICE_MS = 4000;
const TITLE_COLUMNS = 14;

/** A part of the title bar; the ones with the highest rank go first when the bar is too narrow. */
export interface Segment {
  readonly label: string;
  readonly rank: number;
  run?(): void;
}

/** Where the bars stand: behind the panel's edge, over so many columns, the footer ending in this row. */
interface BarPlace {
  readonly edge: number;
  readonly columns: number;
  readonly row: number;
}

interface Footer {
  readonly status: string;
  readonly hints: readonly string[];
  readonly question?: StageQuestion | undefined;
}

interface Button {
  readonly label: string;
  readonly row: number;
  readonly from: number;
  readonly to: number;
  run(): void;
}

/** The title bar and the footer around a stage: how they look, and which button the pointer is on. */
export class ViewerBars {
  readonly #theme: () => Theme;
  readonly #changed: () => void;
  #buttons: Button[] = [];
  #hovered: string | undefined;
  #notice: { readonly text: string; readonly timer: ReturnType<typeof setTimeout> } | undefined;

  constructor(theme: () => Theme, changed: () => void) {
    this.#theme = theme;
    this.#changed = changed;
  }

  notice(text: string): void {
    this.clearNotice();
    const timer = setTimeout(() => {
      this.#notice = undefined;
      this.#changed();
    }, NOTICE_MS).unref();
    this.#notice = { text: plainLine(text), timer };
    this.#changed();
  }

  clearNotice(): void {
    clearTimeout(this.#notice?.timer);
    this.#notice = undefined;
  }

  /** The buttons belong to the frame they were drawn in. */
  begin(): void {
    this.#buttons = [];
  }

  at(x: number, y: number): Button | undefined {
    return this.#buttons.find(({ row, from, to }) => row === y && x >= from && x < to);
  }

  hover(button: Button | undefined): void {
    if (this.#hovered === button?.label) return;
    this.#hovered = button?.label;
    this.#changed();
  }

  title({ edge, columns }: BarPlace, title: string, segments: readonly Segment[], focused: boolean): string {
    const theme = this.#theme();
    const widthOf = (items: readonly Segment[]): number =>
      items.reduce((sum, { label }) => sum + visibleWidth(label) + 2, 0);
    let shown = segments;
    for (let rank = Math.max(...segments.map((item) => item.rank)); rank > 0; rank--) {
      if (widthOf(shown) <= columns - TITLE_COLUMNS) break;
      shown = shown.filter((segment) => segment.rank !== rank);
    }
    const width = widthOf(shown);
    const name = truncateToWidth(` ${plainLine(title)}`, Math.max(0, columns - width), "…");
    let at = edge + columns - width;
    const bar = shown.map(({ label, run }) => {
      const from = at;
      at += visibleWidth(label) + 2;
      if (!run) return theme.fg("muted", ` ${label} `);
      this.#buttons.push({ label, run, row: 0, from, to: at });
      const text = theme.fg("accent", ` ${label} `);
      return this.#hovered === label ? theme.inverse(text) : text;
    });
    const gap = " ".repeat(Math.max(0, columns - width - visibleWidth(name)));
    const line = theme.fg("text", theme.bold(name)) + gap + bar.join("");
    return theme.bg(focused ? "selectedBg" : "toolPendingBg", truncateToWidth(line, columns, ""));
  }

  /** What is on show, or what just happened, and the keys that help here; a question of the page comes first. */
  footer(place: BarPlace, { hints, question, status }: Footer): string[] {
    if (question) return this.#asked(place, question);
    const theme = this.#theme();
    const { columns } = place;
    const left = this.#notice
      ? theme.fg("accent", ` ${this.#notice.text}`)
      : theme.fg("muted", ` ${plainLine(status)}`);
    const used = visibleWidth(left);
    const right = hints.find((hint) => used + visibleWidth(hint) + 3 <= columns) ?? "";
    const gap = " ".repeat(Math.max(1, columns - used - visibleWidth(right) - 1));
    return [truncateToWidth(left + gap + theme.fg("dim", right), columns, "…")];
  }

  /** A question over as many rows as it takes, up to half of the viewer's, with the answers behind it. */
  #asked({ edge, columns, row }: BarPlace, { text, answer }: StageQuestion): string[] {
    const theme = this.#theme();
    const all = wrapTextWithAnsi(plainLine(text), Math.max(1, columns - 2));
    const lines = all.slice(0, Math.max(1, row >> 1));
    if (lines.length < all.length) lines.push(`${truncateToWidth(lines.pop() ?? "", Math.max(1, columns - 3), "")}…`);
    const answers = [
      { label: "Yes", accept: true },
      { label: "No", accept: false },
    ];
    if (visibleWidth(lines.at(-1) ?? "") > columns - 11) lines.push("");
    let at = edge + visibleWidth(lines.at(-1) ?? "") + 2;
    const buttons = answers.map(({ label, accept }) => {
      const from = at;
      at += label.length + 2;
      this.#buttons.push({ label, row, from, to: at, run: () => answer(accept) });
      return theme.fg("accent", ` ${label} `);
    });
    return lines.map((line, index) => {
      const last = index === lines.length - 1 ? buttons.join("") : "";
      return truncateToWidth(theme.fg("warning", ` ${line} `) + last, columns, "");
    });
  }
}
