import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import type { Component, TUI, TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import type { AcpPlanEntry, Quiet } from "../acp/types.ts";
import { clip } from "../kit/layout/cells.ts";
import { Line } from "../kit/layout/line.ts";
import { formatDuration } from "../kit/text.ts";
import type { ActiveSession } from "../sessions/active.ts";
import type { SwarmStatus } from "../swarm/status.ts";
import { guarded } from "./card.ts";
import { planProgress } from "./cards.ts";
import { teamRows, type OpenActivity } from "./team-rows.ts";
import { View, type Palette } from "./view.ts";

export const ACTIVITY_WIDGET_KEY = "antigravity-activity";

/** What a client without a terminal gets. */
const PLAIN_WIDTH = 80;
const PLAIN_ROWS = 10;
/** The share of the screen it may take, and its bounds. */
const SHARE = 4;
const [LEAST_ROWS, MOST_ROWS] = [3, 7];

export interface Silence {
  readonly elapsedMs: number;
  readonly modelId: string;
  readonly phase: "thinking" | "generating";
}

/** What AGY does right now, above the editor: its agents or command, its plan, its tools, and how long it has been silent. */
export class ActivityWidget {
  readonly #session: Pick<ActiveSession, "ui" | "context">;
  readonly #open: OpenActivity;
  readonly #tools = new Map<string, string>();
  #command: string | undefined;
  #team: SwarmStatus | undefined;
  #plan: readonly AcpPlanEntry[] = [];
  #silence: Silence | undefined;
  #quiet: Quiet | undefined;
  /** Where it is shown now; Pi drops it with the session. */
  #shownOn: ExtensionUIContext | undefined;
  #rows: ActivityRows | undefined;
  #sent = "";

  constructor(session: Pick<ActiveSession, "ui" | "context">, open: OpenActivity) {
    this.#session = session;
    this.#open = open;
  }

  showCommand(name: string): void {
    this.#command = name;
    this.#changed();
  }

  showTeam(team: SwarmStatus | undefined): void {
    this.#team = team;
    this.#changed();
  }

  showPlan(entries: readonly AcpPlanEntry[]): void {
    this.#plan = entries;
    this.#changed();
  }

  showSilence(silence: Silence | undefined): void {
    this.#silence = silence;
    this.#changed();
  }

  showQuiet(quiet: Quiet | undefined): void {
    this.#quiet = quiet;
    this.#changed();
  }

  toolStarted(id: string, name: string): void {
    this.#tools.delete(id);
    this.#tools.set(id, name);
    this.#changed();
  }

  toolEnded(id: string): void {
    this.#tools.delete(id);
    this.#changed();
  }

  /** A turn ended while a Swarm goes on. */
  clearTools(): void {
    this.#tools.clear();
    this.#silence = undefined;
    this.#changed();
  }

  clear(): void {
    this.#command = undefined;
    this.#team = undefined;
    this.#plan = [];
    this.clearTools();
  }

  lines(palette: Palette, width = PLAIN_WIDTH, rows = PLAIN_ROWS): Line[] {
    const view = new View(false, palette);
    const others = this.#others(view);
    const team = this.#team?.members.length ? this.#team : undefined;
    const own = team ? teamRows(team, width, Math.max(2, rows - others.length), view, this.#open) : [];
    return [...own, ...others.map((text) => new Line(clip(text, width), () => this.#open()))];
  }

  /** What there is to say beside the team, whose own rows name what each of its agents does. */
  #others(view: View): string[] {
    const texts: string[] = [];
    const tools = [...this.#tools.values()];
    const hasTeam = Boolean(this.#team?.members.length);
    if (!hasTeam && this.#command)
      texts.push(`${view.paint("accent", `◆ AGY ${this.#command}`)} ${view.muted("active")}`);
    if (this.#plan.length) {
      const { done, step } = planProgress(this.#plan, 72);
      texts.push(view.muted(`☑ Plan ${done}${step}`));
    }
    if (!hasTeam && tools.length) {
      const more = tools.length > 1 ? ` (+${tools.length - 1})` : "";
      texts.push(view.dim(`… AGY ${tools.at(-1)}${more}`));
    }
    if (this.#quiet) {
      const { quietMs, limitMs } = this.#quiet;
      const ends = `the turn ends at ${formatDuration(limitMs)}`;
      texts.push(view.paint("warning", `! Nothing new for ${formatDuration(quietMs)} · ${ends}`));
    } else if (!hasTeam && this.#silence) {
      const { elapsedMs, modelId, phase } = this.#silence;
      const seconds = Math.max(1, Math.round(elapsedMs / 1000));
      const doing = phase === "generating" ? phase : "thinking / generating";
      texts.push(view.dim(`◌ AGY ${doing} (${modelId} · ${seconds}s)…`));
    }
    return texts;
  }

  #changed(): void {
    const { ui, context } = this.#session;
    if (!ui) return;
    if (context?.mode !== "tui") return this.#send(ui);
    const isEmpty = !this.lines(ui.theme).length;
    if (this.#shownOn === ui && !isEmpty) return this.#rows?.changed();
    if (this.#shownOn !== ui && isEmpty) return;
    this.#shownOn = isEmpty ? undefined : ui;
    this.#rows = undefined;
    if (isEmpty) return ui.setWidget(ACTIVITY_WIDGET_KEY, undefined, { placement: "aboveEditor" });
    const component = (tui: TUI): Component =>
      (this.#rows = new ActivityRows(tui, (width, rows) => this.lines(ui.theme, width, rows)));
    ui.setWidget(ACTIVITY_WIDGET_KEY, component, { placement: "aboveEditor" });
  }

  #send(ui: ExtensionUIContext): void {
    const texts = this.lines(ui.theme).map(({ text }) => text);
    if (texts.join("\n") === this.#sent) return;
    this.#sent = texts.join("\n");
    ui.setWidget(ACTIVITY_WIDGET_KEY, texts.length ? texts : undefined, { placement: "aboveEditor" });
  }
}

/** The rows of the widget as a component, whose parts can be clicked. They are drawn anew only when something changed. */
class ActivityRows implements Component {
  readonly #tui: TUI;
  readonly #draw: (width: number, rows: number) => readonly Line[];
  #lines: readonly Line[] = [];
  #rows: string[] = [];
  #size = "";
  #width = 0;

  constructor(tui: TUI, draw: (width: number, rows: number) => readonly Line[]) {
    this.#tui = tui;
    this.#draw = draw;
  }

  /** Agents are looked at every two seconds: only what looks different is drawn. */
  changed(): void {
    const before = this.#rows.join("\n");
    this.invalidate();
    if (!this.#width || this.render(this.#width).join("\n") !== before) this.#tui.requestRender();
  }

  render(width: number): string[] {
    const { rows } = this.#tui.terminal;
    const size = `${width}x${rows}`;
    if (size === this.#size) return this.#rows;
    this.#size = size;
    this.#width = width;
    this.#rows = guarded(width, () => {
      this.#lines = this.#draw(
        Math.max(1, width - 2),
        Math.max(LEAST_ROWS, Math.min(MOST_ROWS, Math.floor(rows / SHARE))),
      );
      return this.#lines.map(({ text }) => clip(` ${text}`, width));
    });
    return this.#rows;
  }

  invalidate(): void {
    this.#size = "";
  }

  handleMouse({ type, button, x, y }: TuiMouseEvent): TuiMouseEventResult | undefined {
    const act = type === "click" && button === "left" ? this.#lines[y]?.at(x - 1) : undefined;
    act?.();
    return act && { handled: true };
  }
}
