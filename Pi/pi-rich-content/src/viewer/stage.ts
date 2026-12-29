import type { TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import { cellWidth, clip, wrapText } from "../kit/layout/cells.ts";
import type { Line } from "../kit/layout/line.ts";
import type { Area } from "./camera.ts";
import type { ChatLink } from "./chat-link.ts";
import type { DrawingScreen, ViewerTheme } from "./display.ts";

export interface StageHost {
  theme(): ViewerTheme;
  readonly chat: ChatLink;
  changed(): void;
  /** False once Pi no longer draws the viewer, for example after it left fullscreen mode. */
  mounted(): boolean;
  typing(): boolean;
  notice(text: string): void;
  copy(text: string): void;
  /** Gives the keyboard back to the chat; over the whole screen that closes the viewer. */
  leave(): void;
}

/** Something to do with what is on show: a button of the title, and with its key an entry behind "More". */
export interface StageButton {
  readonly label: string;
  /** What it does, where the label is only a sign. */
  readonly name?: string;
  /** As Pi names keys. */
  readonly key?: string;
  run(): void;
}

export interface StageQuestion {
  /** Who asks, or what for. */
  readonly title: string;
  /** All of what a yes would let happen. */
  readonly text: string;
  readonly yes: string;
  /** It came while the user may be typing: any other letter than an answer says no. */
  readonly wary?: boolean;
  answer(accept: boolean): void;
}

/** One item on show: it draws inside the viewer's frame and takes the keys and mouse events the viewer does not use. */
export interface Stage {
  /** Keys go to a page of its own; other stages leave the common ones to the viewer. */
  readonly takesKeys?: boolean;
  /** Something on it is closed with Escape first. */
  readonly holdsEscape?: boolean;
  readonly editing?: boolean;
  /** A click can move the text cursor into or out of a field. */
  readonly released?: Promise<unknown>;
  readonly selecting?: boolean;
  readonly select?: (() => void) | undefined;
  selectionBar?(width: number): Line | undefined;
  revealRegion?(anchor: string): void;
  readonly inUse?: boolean;
  readonly buttons: readonly StageButton[];
  /** What the stage asks the user before anything else happens on it. */
  readonly question?: StageQuestion | undefined;
  /** At most `area.rows` rows, each at most `area.columns` wide. */
  render(area: Area): readonly string[];
  status(): string;
  hint(): string;
  key(data: string): boolean;
  mouse(event: TuiMouseEvent, area: Area): TuiMouseEventResult | undefined;
  attach?(screen: DrawingScreen | undefined): void;
  dispose(): void;
}

/** So many cells stay free at each side of a message where there is room for them. */
const MARGIN = 2;

const messageLines = ({ columns }: Area, message: string): string[] =>
  wrapText(message, Math.max(1, columns - (columns > 20 ? 2 * MARGIN : 0)));

export function messageRows({ theme }: Pick<StageHost, "theme">, area: Area, message: string): string[] {
  return centeredRows(theme, area, messageLines(area, message));
}

function centeredRows(theme: StageHost["theme"], area: Area, all: string[]): string[] {
  const lines = all.length > area.rows ? [...all.slice(0, area.rows - 1), "…"] : all;
  const top = Math.max(0, Math.floor((area.rows - lines.length) / 2));
  const centered = lines.map((line) => {
    const left = Math.max(0, Math.floor((area.columns - cellWidth(line)) / 2));
    return " ".repeat(left) + theme().fg("muted", clip(line, area.columns));
  });
  return [...Array.from({ length: top }, () => ""), ...centered];
}

interface MessageOptions {
  readonly status?: string;
  readonly action?: { readonly key: string; readonly label: string; run(): void };
}

/** An item that cannot be drawn: what it is, and optionally one thing to do about it. */
export class MessageStage implements Stage {
  readonly buttons: readonly StageButton[];
  readonly #host: Pick<StageHost, "theme" | "changed">;
  readonly #message: string;
  readonly #options: MessageOptions;
  #cut = true;
  #asked = false;

  constructor(host: Pick<StageHost, "theme" | "changed">, message: string, options: MessageOptions = {}) {
    this.#host = host;
    this.#message = message;
    this.#options = options;
    const { action } = options;
    this.buttons = action ? [{ ...action, run: () => this.#act() }] : [];
  }

  /** Where the area is too small for the message, all of it is read before anything is allowed. */
  get question(): StageQuestion | undefined {
    const { action } = this.#options;
    if (!this.#asked || !action) return undefined;
    return {
      title: action.label,
      text: this.#message,
      yes: action.label.toLowerCase(),
      answer: (accept) => {
        this.#asked = false;
        if (accept) action.run();
        else this.#host.changed();
      },
    };
  }

  render(area: Area): readonly string[] {
    const lines = messageLines(area, this.#message);
    this.#cut = lines.length > area.rows;
    return centeredRows(this.#host.theme, area, lines);
  }

  status(): string {
    return this.#options.status ?? "";
  }

  hint(): string {
    const { action } = this.#options;
    return action ? `${action.key} ${action.label.toLowerCase()}` : "";
  }

  key(data: string): boolean {
    if (data.toLowerCase() !== this.#options.action?.key) return false;
    this.#act();
    return true;
  }

  mouse(): undefined {
    return undefined;
  }

  dispose(): void {
    // Holds nothing.
  }

  #act(): void {
    if (!this.#cut) return this.#options.action?.run();
    this.#asked = true;
    this.#host.changed();
  }
}
