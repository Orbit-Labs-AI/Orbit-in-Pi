import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { IDENTITY } from "../identity.ts";
import type { TrayItem } from "../kit/tray/registry.ts";
import { Tray } from "../kit/tray/tray.ts";
import type { SwarmStatus } from "../swarm/status.ts";
import { STATE_WORDS } from "../swarm/text.ts";

/** Beside tasks and artifacts, counted from the right. */
const RANK = 1;

type Look = Pick<TrayItem, "glyph" | "tone" | "label" | "active">;

function lookOf(team: SwarmStatus, isOver: boolean): Look {
  const label = team.title || (team.isSwarm ? "Swarm" : "Agents");
  const { tally } = team;
  if (isOver) {
    if (tally.has("failed")) return { glyph: "✗", tone: "error", label };
    return tally.has("stopped") ? { glyph: "■", tone: "muted", label } : { glyph: "✓", tone: "success", label };
  }
  const asking = team.members.find(({ state }) => state === "asking");
  if (asking) return { glyph: "!", tone: "accent", label: `${asking.name} ${STATE_WORDS.asking}`, active: true };
  return { glyph: "◐", tone: "accent", label, active: true };
}

/** The agents of the session in the row below the input field. Once they are done, they stay until somebody looks. */
export class TeamTray {
  readonly #open: () => Promise<void>;
  #ctx: ExtensionContext | undefined;
  #tray: Tray | undefined;
  #since = 0;
  #shown = "";
  #isOver = false;

  constructor(open: () => Promise<void>) {
    this.#open = open;
  }

  show(ctx: ExtensionContext | undefined, team: SwarmStatus, isOver = false): void {
    if (!ctx) return;
    if (ctx !== this.#ctx) {
      this.dispose();
      this.#ctx = ctx;
      this.#since = team.posts[0]?.at || Date.now();
      this.#shown = "";
      this.#tray = new Tray(IDENTITY.packageName, ctx);
    }
    this.#isOver = isOver;
    const look = lookOf(team, isOver);
    const shown = [team.coordinatorId, look.glyph, look.label].join(" ");
    if (shown === this.#shown) return;
    this.#shown = shown;
    const open = async (): Promise<void> => {
      this.seen();
      await this.#open();
    };
    const since = isOver ? {} : { since: this.#since };
    const item = { key: team.coordinatorId, ...look, ...since, open };
    this.#tray?.show({ rank: RANK, items: [item], list: open });
  }

  /** The user has looked at it, or says something new. */
  seen(): void {
    if (this.#isOver) this.dispose();
  }

  dispose(): void {
    this.#tray?.dispose();
    this.#tray = undefined;
    this.#ctx = undefined;
    this.#isOver = false;
  }
}
