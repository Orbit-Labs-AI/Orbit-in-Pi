import type { AcpPlanEntry } from "../acp/types.ts";
import type { ActiveSession } from "../sessions/active.ts";
import type { SwarmStatus } from "../swarm/status.ts";
import { planProgress } from "./cards.ts";
import { View, type Palette } from "./view.ts";

export const ACTIVITY_WIDGET_KEY = "antigravity-activity";

export interface Silence {
  readonly elapsedMs: number;
  readonly modelId: string;
  readonly phase: "thinking" | "generating";
}

/** What AGY does right now, above the editor: its Swarm or command, its plan, its tools, and how long it has been silent. */
export class ActivityWidget {
  readonly #session: Pick<ActiveSession, "ui">;
  readonly #tools = new Map<string, string>();
  #command: string | undefined;
  #swarm: SwarmStatus | undefined;
  #plan: readonly AcpPlanEntry[] = [];
  #silence: Silence | undefined;
  #drawn = "";

  constructor(session: Pick<ActiveSession, "ui">) {
    this.#session = session;
  }

  showCommand(name: string): void {
    this.#command = name;
    this.#draw();
  }

  showSwarm(swarm: SwarmStatus | undefined): void {
    this.#swarm = swarm;
    this.#draw();
  }

  showPlan(entries: readonly AcpPlanEntry[]): void {
    this.#plan = entries;
    this.#draw();
  }

  showSilence(silence: Silence | undefined): void {
    this.#silence = silence;
    this.#draw();
  }

  toolStarted(id: string, name: string): void {
    this.#tools.delete(id);
    this.#tools.set(id, name);
    this.#draw();
  }

  toolEnded(id: string): void {
    this.#tools.delete(id);
    this.#draw();
  }

  /** A turn ended while a Swarm goes on. */
  clearTools(): void {
    this.#tools.clear();
    this.#silence = undefined;
    this.#draw();
  }

  clear(): void {
    this.#command = undefined;
    this.#swarm = undefined;
    this.#plan = [];
    this.clearTools();
  }

  lines(palette: Palette): string[] {
    const view = new View(false, palette);
    const lines: string[] = [];
    const tools = [...this.#tools.values()];
    if (this.#swarm?.members.length) {
      const { working, waiting, live } = this.#swarm.counts;
      const about = `${working}/${live} working · ${waiting} waiting · board #${this.#swarm.boardHead}`;
      lines.push(`🐝 ${view.paint("accent", this.#swarm.title || "Swarm")} ${view.muted(about)}`);
    } else if (this.#command) lines.push(`⚡ ${view.paint("accent", `AGY ${this.#command}`)} ${view.muted("active")}`);
    if (this.#plan.length) {
      const { done, step } = planProgress(this.#plan, 72);
      lines.push(`📋 ${view.muted(`Plan ${done}${step}`)}`);
    }
    if (tools.length) {
      const more = tools.length > 1 ? ` (+${tools.length - 1})` : "";
      lines.push(view.dim(`⚙ AGY native: ${tools.at(-1)}${more}…`));
    }
    if (this.#silence) {
      const { elapsedMs, modelId, phase } = this.#silence;
      const seconds = Math.max(1, Math.round(elapsedMs / 1000));
      const doing = phase === "generating" ? phase : "thinking / generating";
      lines.push(view.dim(`◌ AGY ${doing} (${modelId} · ${seconds}s)…`));
    }
    return lines;
  }

  #draw(): void {
    const ui = this.#session.ui;
    if (!ui) return;
    const lines = this.lines(ui.theme);
    const drawn = lines.join("\n");
    if (drawn === this.#drawn) return;
    this.#drawn = drawn;
    ui.setWidget(ACTIVITY_WIDGET_KEY, lines.length ? lines : undefined, { placement: "aboveEditor" });
  }
}
