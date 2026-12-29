import {
  isKeyRelease,
  matchesKey,
  visibleWidth,
  type Component,
  type OverlayHandle,
  type OverlayOptions,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import type { SessionScope } from "../host/scope.ts";
import type { ChatPlace, Selections } from "../host/selections.ts";
import { formatKey } from "../kit/keys.ts";

interface BarAction {
  readonly label: string;
  /** The shortcut that does the same, which also works without the bar; empty when the user took it away. */
  readonly key: string;
  run(): void;
}

/** An action in the words there is room for, and its columns in the bar. */
interface Button {
  readonly action: BarAction;
  readonly key: string;
  readonly from: number;
  readonly to: number;
}

/** The actions side by side. Where not all of them fit, their shortcuts go, not their names. */
function buttonsFor(actions: readonly BarAction[], room: number): Button[] {
  const laidOut = (hints: boolean): Button[] => {
    let from = 0;
    return actions.map((action) => {
      const key = hints && action.key ? ` ${formatKey(action.key)}` : "";
      const button = { action, key, from, to: from + visibleWidth(` ${action.label}${key} `) };
      from = button.to + 1;
      return button;
    });
  };
  const buttons = laidOut(true);
  return (buttons.at(-1)?.to ?? 0) <= room ? buttons : laidOut(false);
}

/** The first row of something so high: below a passage, else above it, or over its last rows when it fills the chat. */
export function rowBeside({ chat, rows }: ChatPlace, height = 1): number {
  const lowest = chat.last - height + 1;
  if (rows.last < lowest) return Math.max(rows.last + 1, chat.first);
  return rows.first - height < chat.first ? lowest : Math.min(rows.first - height, lowest);
}

/** What can be done with a selection, in one line right beside it. It goes with the next click elsewhere or key. */
export class SelectionBar implements Component {
  readonly #scope: SessionScope;
  readonly #selections: Pick<Selections, "place">;
  readonly #actions: readonly BarAction[];
  readonly #unlisten: () => void;
  #overlay: OverlayHandle | undefined;
  #column = 0;

  constructor(scope: SessionScope, selections: Pick<Selections, "place">, actions: readonly BarAction[]) {
    this.#scope = scope;
    this.#selections = selections;
    this.#actions = actions;
    this.#unlisten = scope.ctx.ui.onTerminalInput((data) => {
      if (!this.#overlay || isKeyRelease(data)) return undefined;
      this.hide();
      // Only the bar is meant: in Pi the key would also stop an answer that is being written.
      return matchesKey(data, "escape") ? { consume: true } : undefined;
    });
  }

  /** Beside the column where the user let go. The keyboard stays where it is. */
  show(column: number): void {
    const { screen } = this.#scope.surface;
    this.hide();
    if (!screen || !this.#scope.enabled) return;
    this.#column = column;
    const options: OverlayOptions = { nonCapturing: true, visible: () => this.#row !== undefined };
    // Pi reads them for every frame, so the bar follows the chat when it is scrolled or gets another width.
    Object.defineProperties(options, {
      row: { get: () => this.#row ?? 0 },
      col: { get: () => this.#left },
      width: { get: () => this.#width },
    });
    this.#overlay = screen.showOverlay(this, options);
  }

  hide(): void {
    this.#overlay?.hide();
    this.#overlay = undefined;
  }

  /** A press anywhere else takes it away before Pi looks what was pressed: over a bar it would select the screen's text. */
  pressed(x: number, y: number): void {
    const { col = 0, height = 0, row = 0, width = 0 } = this.#overlay?.getBounds() ?? {};
    if (x < col || x >= col + width || y < row || y >= row + height) this.hide();
  }

  render(): string[] {
    const { theme } = this.#scope.ctx.ui;
    const words = this.#buttons.map(({ action, key }) => {
      return ` ${theme.fg("accent", action.label)}${theme.fg("muted", key)} `;
    });
    return [theme.bg("selectedBg", words.join(theme.fg("dim", "│")))];
  }

  invalidate(): void {
    // Drawn anew for every frame.
  }

  /** At the press already, while the selection is still there: Pi takes it away behind this. */
  handleMouse({ type, x }: TuiMouseEvent): TuiMouseEventResult {
    const action = this.#buttons.find(({ from, to }) => x >= from && x < to)?.action;
    if (type === "press" && action) {
      this.hide();
      action.run();
    }
    return { handled: true };
  }

  dispose(): void {
    this.#unlisten();
    this.hide();
  }

  get #row(): number | undefined {
    const { place } = this.#selections;
    return place && rowBeside(place);
  }

  get #buttons(): Button[] {
    const { left, right } = this.#selections.place?.chat ?? { left: 0, right: Number.POSITIVE_INFINITY };
    const room = right - left;
    return buttonsFor(room < 28 ? this.#actions.slice(0, 2) : this.#actions, room);
  }

  get #width(): number {
    return this.#buttons.at(-1)?.to ?? 0;
  }

  get #left(): number {
    const { chat } = this.#selections.place ?? {};
    return chat ? Math.max(chat.left, Math.min(this.#column, chat.right - this.#width - 1)) : 0;
  }
}
