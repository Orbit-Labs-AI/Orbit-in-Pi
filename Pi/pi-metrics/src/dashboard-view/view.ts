import { applyDashboardDelta, type DashboardDelta, type WindowTrim } from "../protocol/delta.ts";
import type { DashboardSnapshot } from "../protocol/snapshot.ts";
import { Agents } from "./agents.ts";
import { padCells } from "./cells.ts";
import { footer, help, tabBar, title, waitingLines } from "./chrome.ts";
import { Codemode } from "./codemode.ts";
import { Context } from "./context.ts";
import type { DashboardHost, DashboardLook, DashboardPointer, Tab } from "./contract.ts";
import { Inspector } from "./inspector.ts";
import { Overview } from "./overview.ts";
import { createPalette, type Palette } from "./palette.ts";
import { Line, type Row } from "./rows.ts";
import { groupWidth, Groups, WIDEST } from "./sheet.ts";
import { Trajectory } from "./trajectory.ts";

export type { DashboardHost, DashboardLook, DashboardPointer } from "./contract.ts";

const shortcuts = new Map([
  ["h", "left"],
  ["j", "down"],
  ["k", "up"],
  ["l", "right"],
  ["g", "home"],
  ["G", "end"],
  ["ctrl+u", "pageUp"],
  ["ctrl+d", "pageDown"],
  ["backspace", "escape"],
  [" ", "space"],
]);

/** Free columns at both sides, so that nothing sticks to the edge of the pane. */
const MARGIN = 1;
/** From this height on there is a blank row above and below what a tab shows. */
const AIRY = 20;

const indented = (row: Row): Row => (typeof row === "string" ? " ".repeat(MARGIN) + row : row.indent(MARGIN));

export class DashboardView {
  readonly #host: DashboardHost;
  readonly #tabs: readonly Tab[];
  readonly #truecolor: boolean;
  #active: Tab;
  #hostTheme: DashboardLook["theme"];
  #theme: DashboardLook["theme"];
  #palette: Palette;
  #all = true;
  #help = false;
  #snapshot: DashboardSnapshot | null = null;
  #columns = 80;
  #screen: Row[] = [];

  constructor(host: DashboardHost, look: DashboardLook) {
    this.#host = host;
    this.#truecolor = look.truecolor;
    this.#hostTheme = look.theme;
    this.#theme = look.theme;
    this.#palette = createPalette(this.#theme, this.#truecolor);
    const inspector = new Inspector(host);
    const read = (blockId: string) => {
      this.#active = inspector;
      inspector.readContext(blockId);
    };
    const tabs = [
      new Overview(),
      new Agents(host),
      new Context(read),
      inspector,
      new Trajectory(host),
      new Codemode(host),
    ] as const;
    this.#tabs = tabs;
    this.#active = tabs[0];
  }

  // Repeated reports on a redraw must not undo a manual switch with t.
  appearance(theme: DashboardLook["theme"]): void {
    if (theme === this.#hostTheme) return;
    this.#hostTheme = theme;
    this.#useTheme(theme);
  }

  #useTheme(theme: DashboardLook["theme"]) {
    if (theme === this.#theme) return;
    this.#theme = theme;
    this.#palette = createPalette(theme, this.#truecolor);
  }

  receive(delta: DashboardDelta): void {
    let trim: WindowTrim | undefined;
    const snapshot = applyDashboardDelta(this.#snapshot, delta, (_next, removed) => {
      trim = removed;
    });
    if (!snapshot) return;
    this.#snapshot = snapshot;
    for (const tab of this.#tabs) tab.receive?.({ snapshot, delta, trim });
  }

  #select(tab: Tab): void {
    this.#active = tab;
    if (this.#snapshot) tab.enter?.();
  }

  #scope(): void {
    this.#all = !this.#all;
  }

  press(key: string): void {
    if (!key) return;
    if (key === "ctrl+c") return this.#host.close();
    if (this.#active.capture?.(key)) return;
    if (this.#help) {
      if (key === "escape" || key === "?" || key === "q") this.#help = false;
      return;
    }
    switch (key) {
      case "q":
        return this.#host.close();
      case "r":
        return this.#host.refresh();
      case "?":
        this.#help = true;
        return;
      case "t":
        return this.#useTheme(this.#theme === "dark" ? "light" : "dark");
      case "a":
        return this.#scope();
      case "tab":
      case "shift+tab": {
        const count = this.#tabs.length;
        const next = this.#tabs[(this.#tabs.indexOf(this.#active) + (key === "tab" ? 1 : count - 1)) % count];
        if (next) this.#select(next);
        return;
      }
    }
    const target = /^[1-9]$/.test(key) ? this.#tabs[Number(key) - 1] : undefined;
    if (target) this.#select(target);
    else if (this.#snapshot) this.#active.press(shortcuts.get(key) ?? key, this.#inner(this.#columns));
  }

  point({ kind, column, row }: DashboardPointer): void {
    if (kind !== "click") return this.press(kind === "wheelUp" ? "up" : "down");
    const line = this.#screen[row];
    if (column >= 0 && column < this.#columns && line instanceof Line) line.click(column);
  }

  #inner(columns: number): number {
    return Math.min(columns - 2 * MARGIN, WIDEST);
  }

  render(columns: number, rows: number): string[] {
    // A Rex split can briefly shrink below the minimum that the charts can lay out.
    this.#columns = Math.max(0, Math.floor(columns));
    const visible = Math.max(0, Math.floor(rows));
    const cols = Math.max(20, this.#columns);
    const height = Math.max(8, visible);
    const snap = this.#snapshot;
    const p = this.#palette;
    const active = this.#active;
    const inner = this.#inner(cols);
    const blank = height < AIRY ? [] : [""];
    const scope = active.scoped && { all: this.#all, toggle: () => this.#scope() };
    const top: Row[] = [
      indented(title(snap, p, inner, scope)),
      tabBar(this.#tabs, active, snap, p, cols, (tab) => this.#select(tab)),
      ...blank,
    ];
    const bodyRows = height - top.length - blank.length - 1;
    const body = this.#help
      ? new Groups().draw(help(this.#tabs, groupWidth(inner), p), inner, bodyRows, p)
      : snap
        ? active.draw({ snap, cols: inner, p, bodyRows, includeAllAgents: this.#all })
        : waitingLines(p);
    const screen = [...top];
    for (let i = 0; i < bodyRows; i++) screen.push(indented(body[i] ?? ""));
    screen.push(...blank, indented(footer(active, p, inner, this.#tabs.length)));
    screen.length = visible;
    this.#screen = screen;
    return screen.map((line) => padCells(typeof line === "string" ? line : line.text, this.#columns));
  }
}
