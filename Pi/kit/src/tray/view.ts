import type { ExtensionUIContext, Theme } from "@earendil-works/pi-coding-agent";
import {
  getKeybindings,
  isKeyRelease,
  type Component,
  type TUI,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import { layoutTray, type Cell } from "./layout.ts";
import { registry } from "./registry.ts";

interface Placed extends Cell {
  readonly start: number;
}

const MINUTE = 60_000;

export class TrayView implements Component {
  readonly #tui: TUI;
  readonly #theme: Theme;
  readonly #release: () => void;
  #clock: NodeJS.Timeout | undefined;
  #cells: readonly Placed[] = [];
  #width = 0;
  #selected: string | undefined;
  #pressed: Cell | undefined;
  #drawn: string[] | undefined;

  constructor(tui: TUI, theme: Theme, ui: Pick<ExtensionUIContext, "onTerminalInput">) {
    this.#tui = tui;
    this.#theme = theme;
    this.#release = ui.onTerminalInput((data) => this.#key(data));
    registry().redraw = this.#redraw;
  }

  dispose(): void {
    this.#release();
    clearInterval(this.#clock);
    const state = registry();
    if (state.redraw === this.#redraw) {
      // Pi clears widgets before shutdown on reload. A broken plugin may never withdraw its old actions.
      state.sources.clear();
      delete state.redraw;
    }
  }

  invalidate(): void {
    this.#drawn = undefined;
  }

  readonly #redraw = (): void => {
    this.invalidate();
    this.#tui.requestRender();
  };

  render(width: number): string[] {
    if (this.#width === width && this.#drawn) return this.#drawn;
    this.#width = width;
    const cells = layoutTray(registry().sources.values(), width - 2, Date.now());
    let left = width - cells.reduce((used, { width }) => used + width, 0);
    const prefix = left >= 2 ? " ".repeat(left - 2) + this.#theme.fg("dim", "↓ ") : " ".repeat(left);
    this.#cells = cells.map((cell) => {
      const start = left;
      left += cell.width;
      return { ...cell, start };
    });
    if (!cells.some((cell) => cell.key === this.#selected)) this.#selected = undefined;
    if (cells.some(({ since }) => since !== undefined)) this.#clock ??= setInterval(this.#redraw, MINUTE).unref();
    else {
      clearInterval(this.#clock);
      this.#clock = undefined;
    }
    this.#drawn = cells.length ? [prefix + cells.map((cell) => this.#paint(cell)).join("")] : [];
    return this.#drawn;
  }

  #paint({ key, text, tone, glyph, active }: Cell): string {
    if (key === this.#selected) return this.#theme.inverse(` ${text} `);
    const label = this.#theme.fg(active ? "text" : "muted", text.slice(glyph.length));
    return ` ${this.#theme.fg(tone, glyph)}${label} `;
  }

  handleMouse({ type, button, x, ctrl, alt, shift }: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (button !== "left" || ctrl || alt || shift) return;
    if (type === "press") {
      this.#pressed = this.#cells.find((cell) => x >= cell.start && x < cell.start + cell.width);
      // Claim the press before Pi starts selecting text. Never take the keyboard from the editor.
      return this.#pressed && { handled: true, render: false };
    }
    // What the finger went down on counts: the row can move before it comes up.
    const cell = this.#pressed;
    if (type !== "click" || !cell) return;
    this.#pressed = undefined;
    if (this.#selected) this.#select(undefined);
    void cell.open();
    return { handled: true, render: false };
  }

  #key(data: string): { consume: true } | undefined {
    if (isKeyRelease(data)) return;
    const keys = getKeybindings();
    if (!this.#selected) {
      if (this.#cells.length && keys.matches(data, "tui.editor.cursorDown") && this.#emptyEditor())
        return this.#select(0);
      return;
    }
    const index = this.#cells.findIndex(({ key }) => key === this.#selected);
    if (index < 0 || !this.#emptyEditor()) {
      this.#select(undefined);
      return;
    }
    if (keys.matches(data, "tui.editor.cursorLeft")) return this.#select(Math.max(0, index - 1));
    if (keys.matches(data, "tui.editor.cursorRight")) return this.#select(Math.min(this.#cells.length - 1, index + 1));
    this.#select(undefined);
    if (keys.matches(data, "tui.select.confirm")) {
      void this.#cells[index]?.open();
      return { consume: true };
    }
    if (
      keys.matches(data, "tui.select.cancel") ||
      keys.matches(data, "tui.editor.cursorUp") ||
      keys.matches(data, "tui.editor.cursorDown")
    )
      return { consume: true };
    return;
  }

  #select(index: number | undefined): { consume: true } {
    this.#selected = index === undefined ? undefined : this.#cells[index]?.key;
    this.#redraw();
    return { consume: true };
  }

  #emptyEditor(): boolean {
    const screen: TUI & { getFocusedComponent?: () => unknown } = this.#tui;
    const field = typeof screen.getFocusedComponent === "function" && screen.getFocusedComponent();
    return (
      typeof field === "object" &&
      field !== null &&
      "getText" in field &&
      typeof field.getText === "function" &&
      field.getText() === ""
    );
  }
}
