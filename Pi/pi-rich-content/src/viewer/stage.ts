import { truncateToWidth, visibleWidth, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import { plainLine } from "../kit/text.ts";
import type { Area } from "./camera.ts";
import type { ChatLink } from "./chat-link.ts";
import type { ViewerTheme } from "./display.ts";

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

export interface StageButton {
  readonly label: string;
  run(): void;
}

export interface StageQuestion {
  readonly text: string;
  answer(accept: boolean): void;
}

/** One item on show: it draws inside the viewer's frame and takes the keys and mouse events the viewer does not use. */
export interface Stage {
  /** Keys go to a page of its own; other stages leave the common ones to the viewer. */
  readonly takesKeys?: boolean;
  /** Something on it is closed with Escape first. */
  readonly holdsEscape?: boolean;
  readonly editing?: boolean;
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
  suspend?(): void;
  dispose(): void;
}

export function messageRows({ theme }: Pick<StageHost, "theme">, area: Area, message: string): string[] {
  const lines = message
    .split("\n")
    .slice(0, area.rows)
    .map((line) => truncateToWidth(plainLine(line), area.columns, "…"));
  const top = Math.max(0, Math.floor((area.rows - lines.length) / 2));
  const centered = lines.map((line) => {
    const left = Math.max(0, Math.floor((area.columns - visibleWidth(line)) / 2));
    return " ".repeat(left) + theme().fg("muted", line);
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
  readonly #host: Pick<StageHost, "theme">;
  readonly #message: string;
  readonly #options: MessageOptions;

  constructor(host: Pick<StageHost, "theme">, message: string, options: MessageOptions = {}) {
    this.#host = host;
    this.#message = message;
    this.#options = options;
    this.buttons = options.action ? [options.action] : [];
  }

  render(area: Area): readonly string[] {
    return messageRows(this.#host, area, this.#message);
  }

  status(): string {
    return this.#options.status ?? "";
  }

  hint(): string {
    const { action } = this.#options;
    return action ? `${action.key} ${action.label.toLowerCase()}` : "";
  }

  key(data: string): boolean {
    const { action } = this.#options;
    if (data.toLowerCase() !== action?.key) return false;
    action.run();
    return true;
  }

  mouse(): undefined {
    return undefined;
  }

  dispose(): void {
    // Holds nothing.
  }
}
