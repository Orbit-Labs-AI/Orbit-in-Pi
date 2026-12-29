import { Line } from "../kit/layout/line.ts";
import { List } from "../kit/layout/list.ts";
import type { Look } from "../kit/layout/look.ts";
import { titleRow, type Panel } from "../kit/layout/panel.ts";
import type { Action, View } from "../kit/layout/view.ts";
import { applyDashboardDelta, type DashboardDelta, type WindowTrim } from "../protocol/delta.ts";
import type { DashboardSnapshot } from "../protocol/snapshot.ts";
import { Agents } from "./agents.ts";
import { Codemode } from "./codemode.ts";
import type { Colors } from "./colors.ts";
import { Context } from "./context.ts";
import type { DashboardHost, Surroundings, Tab } from "./contract.ts";
import { Inspector } from "./inspector.ts";
import { Overview } from "./overview.ts";
import { helpView, sessionRow, tabRows } from "./tabs.ts";
import { Trajectory } from "./trajectory.ts";

export type { DashboardHost } from "./contract.ts";

/** From this height on, what belongs to the selected item stands below the tab, which has this part of the rows or more. */
const HIGH = 26;
const UPPER = 0.45;

const ALIASES: Readonly<Record<string, string>> = {
  h: "left",
  j: "down",
  k: "up",
  l: "right",
  g: "home",
  G: "end",
  "ctrl+u": "pageUp",
  "ctrl+d": "pageDown",
  backspace: "escape",
};

/** Keys that belong to what is open, whatever they do in the tab below it. */
const MOVES: ReadonlySet<string> = new Set([
  "enter",
  "escape",
  "space",
  "up",
  "down",
  "left",
  "right",
  "home",
  "end",
  "pageUp",
  "pageDown",
]);

type Screen = Pick<Panel, "open" | "back" | "close" | "redraw" | "view">;

const filled = (lines: readonly Line[], rows: number): Line[] =>
  Array.from({ length: rows }, (_, row) => lines[row] ?? new Line());

/** A view under a title of its own, for a place that is not the whole screen. */
function framed(view: View, width: number, rows: number, look: Look, open?: () => void): Line[] {
  const lines = view.draw(width, Math.max(1, rows - 1), look);
  const all = [titleRow(view.title, view.place, width, look, !open), ...lines];
  return open ? all.map((line) => new Line("", open).add(line).add(" ".repeat(Math.max(0, width - line.width)))) : all;
}

/**
 * The dashboard on the screen of a panel, in a pane of its own as well as over Pi. What is opened from a tab stands
 * beside it or below it where there is room for both, and takes its place where there is not; that is decided anew for
 * every frame, so a turned phone or a dragged pane changes the layout and nothing else.
 */
export class DashboardView implements View {
  readonly title = "Pi Metrics";
  readonly place = "";
  readonly #screen: Screen;
  readonly #host: DashboardHost;
  readonly #colors: Colors;
  readonly #tabs: readonly [Tab, ...Tab[]];
  readonly #opened = new WeakMap<View, Opened>();
  #active: Tab;
  #snapshot: DashboardSnapshot | null = null;

  constructor(screen: Screen, host: DashboardHost, colors: Colors) {
    this.#screen = screen;
    this.#host = host;
    this.#colors = colors;
    const around: Surroundings = {
      look: colors,
      open: (view, above) => this.#open(view, above),
      back: () => screen.back(),
      redraw: () => screen.redraw(),
      ask: (question, receive) => host.ask(question, receive),
      refresh: () => host.refresh(),
    };
    this.#tabs = [
      new Overview(),
      new Agents(around),
      new Context(around),
      new Inspector(around),
      new Trajectory(around),
      new Codemode(around),
    ];
    this.#active = this.#tabs[0];
  }

  get typing(): boolean {
    return this.#active.typing ?? false;
  }

  get actions(): readonly Action[] {
    if (this.typing) return this.#active.actions;
    const { shown } = this.#colors;
    return [
      ...(this.#snapshot ? this.#active.actions : []),
      { key: "?", label: "help", rank: 6, run: () => this.steer("?") },
      { key: "t", label: shown === "dark" ? "light" : "dark", rank: 7, run: () => this.steer("t") },
      { key: "r", label: "refresh", rank: 7, run: () => this.steer("r") },
    ];
  }

  /** A tick has nothing to repaint on a tab without a clock. */
  receive(delta: DashboardDelta): boolean {
    const before = this.#snapshot;
    let trim: WindowTrim | undefined;
    const snapshot = applyDashboardDelta(this.#snapshot, delta, (_next, removed) => {
      trim = removed;
    });
    if (!snapshot) return false;
    this.#snapshot = snapshot;
    this.#colors.follow(snapshot.session.appearance);
    for (const tab of this.#tabs) tab.receive({ snapshot, delta, trim });
    return (
      delta.type !== "live_tick" ||
      before?.session.status !== snapshot.session.status ||
      this.#active instanceof Overview ||
      (this.#active instanceof Codemode && !!delta.codemodeLive)
    );
  }

  bar(width: number, rows: number, look: Look): Line[] {
    if (this.#host.appearance) this.#colors.follow(this.#host.appearance());
    const signed = rows === 1;
    const bar = {
      tabs: this.#tabs,
      active: this.#active,
      snapshot: this.#snapshot,
      signed,
      select: (tab: Tab) => this.#select(tab),
      more: () => this.#menu(),
    };
    if (signed) return tabRows(bar, width, 1, look);
    return [sessionRow(this.#snapshot, width, look), ...tabRows(bar, width, rows - 1, look)];
  }

  draw(width: number, rows: number, look: Look): Line[] {
    return this.lay(width, rows, look);
  }

  press(key: string, text = ""): boolean {
    const active = this.#active;
    if (active.typing) return active.press(key, text);
    const name = ALIASES[key] ?? key;
    return this.steer(name) || (this.#snapshot !== null && active.press(name, text));
  }

  scroll(rows: number): void {
    if (this.#snapshot) this.#active.scroll(rows);
  }

  /** The keys that do the same everywhere. */
  steer(key: string): boolean {
    const tabs = this.#tabs;
    const step = key === "tab" ? 1 : key === "shift+tab" ? tabs.length - 1 : 0;
    const at = step ? (tabs.indexOf(this.#active) + step) % tabs.length : Number(key) - 1;
    const tab = step || /^\d$/.test(key) ? tabs[at] : undefined;
    if (tab) this.#select(tab);
    else if (key === "?") {
      const current = this.#screen.view;
      if (current instanceof Opened && current.isAlone) this.#screen.back();
      else this.#open(helpView(tabs.length), current, true);
    } else if (key === "t") this.#colors.toggle();
    else if (key === "r") this.#host.refresh();
    else if (key === "q" || key === "ctrl+c") this.#screen.close();
    else return false;
    return true;
  }

  /** An action of the tab from within what was opened there, which is closed first. */
  act(key: string): boolean {
    const action = MOVES.has(key) ? undefined : this.#active.actions.find((one) => one.key === key);
    if (!action) return false;
    this.#select(this.#active);
    action.run();
    return true;
  }

  isBeside(width: number): boolean {
    return width >= this.#active.beside;
  }

  /** The tab, with what was opened from it or belongs to its selected item. */
  lay(width: number, rows: number, look: Look, opened?: Opened): Line[] {
    const tab = this.#active;
    if (!this.#snapshot) return filled(waiting(look), rows);
    const beside = this.isBeside(width);
    const preview = !opened && (beside || rows >= HIGH) ? tab.preview?.() : undefined;
    const view = opened?.view ?? preview?.view;
    if (!view) return filled(tab.draw(width, rows, look), rows);
    const open = preview && (() => preview.open());
    if (!opened?.isAlone && beside) {
      const left = (width - 3) >> 1;
      const main = filled(tab.draw(left, rows, look), rows);
      const other = filled(framed(view, width - left - 3, rows, look, open), rows);
      const between = ` ${look.fg("borderMuted", "│")} `;
      return main.map((line, row) =>
        new Line()
          .add(line.add(" ".repeat(Math.max(0, left - line.width))))
          .add(between)
          .add(other[row] ?? ""),
      );
    }
    if (!opened?.isAlone && rows >= HIGH) {
      const most = Math.floor(rows * UPPER);
      const upper = tab.draw(width, most, look);
      const lower = framed(view, width, rows - upper.length - 1, look, open);
      const spare = rows - upper.length - 1 - lower.length;
      const main = spare > 0 && upper.length === most ? tab.draw(width, most + spare, look) : upper;
      return filled([...main, new Line(), ...lower], rows);
    }
    if (!opened) return filled(tab.draw(width, rows, look), rows);
    return filled(opened.isTitled ? view.draw(width, rows, look) : framed(view, width, rows, look), rows);
  }

  back(): void {
    this.#screen.back();
  }

  #select(tab: Tab): void {
    while (this.#screen.view && this.#screen.view !== this) this.#screen.back();
    this.#active = tab;
  }

  #open(view: View, above: View = this, isAlone = false): void {
    const opened = new Opened(this, view, isAlone);
    this.#opened.set(view, opened);
    this.#screen.open(opened, this.#opened.get(above) ?? above);
  }

  #menu(): void {
    const tabs = this.#tabs;
    const badge = (tab: Tab): string => (this.#snapshot && tab.badge?.(this.#snapshot)) || "";
    const list = new List<Tab>(this.#screen, {
      title: "Tabs",
      items: () => tabs,
      id: ({ label }) => label,
      columns: [{ head: "", min: 10, cell: (tab) => tab.label + badge(tab) }],
      note: ({ about }) => about,
      empty: "",
      choose: { label: "go there", run: (tab) => this.#select(tab) },
    });
    list.select(this.#active.label);
    this.#screen.open(list);
  }
}

/** What was opened from a tab. The keys of the dashboard go on working in it. */
class Opened implements View {
  readonly isAlone: boolean;
  /** Whether the panel shows its title, so that it needs none here. */
  isTitled = false;
  readonly view: View;
  readonly #dashboard: DashboardView;

  constructor(dashboard: DashboardView, view: View, isAlone: boolean) {
    this.#dashboard = dashboard;
    this.view = view;
    this.isAlone = isAlone;
  }

  get title(): string {
    return this.view.title;
  }

  get place(): string {
    return this.view.place;
  }

  get actions(): readonly Action[] {
    return this.view.actions;
  }

  get typing(): boolean {
    return this.view.typing ?? false;
  }

  bar(width: number, rows: number, look: Look): Line[] | undefined {
    this.isTitled = rows === 1 && (this.isAlone || !this.#dashboard.isBeside(width));
    return this.isTitled ? undefined : this.#dashboard.bar(width, rows, look);
  }

  draw(width: number, rows: number, look: Look): readonly Line[] {
    return this.#dashboard.lay(width, rows, look, this);
  }

  press(key: string, text = ""): boolean {
    if (this.typing) return this.view.press(key, text);
    const name = ALIASES[key] ?? key;
    if (this.view.press(name, text) || this.#dashboard.steer(name) || this.#dashboard.act(name)) return true;
    if (key !== "backspace") return false;
    this.#dashboard.back();
    return true;
  }

  scroll(rows: number): void {
    this.view.scroll(rows);
  }

  dispose(): void {
    this.view.dispose?.();
  }
}

const waiting = (look: Look): Line[] => [new Line(`  ${look.fg("accent", "Connecting to the session…")}`)];
