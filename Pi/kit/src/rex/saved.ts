import { hash } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isRecord, readJsonRecord, sweepRecords, writeJsonAtomic } from "../json.ts";
import { dataDirectory, type PackageIdentity } from "../package.ts";
import { errorMessage } from "../text.ts";
import type { RexClient } from "./client.ts";
import { presentBlocks } from "./layout.ts";
import { isLeftOver } from "./leftover.ts";
import type { PaneMark } from "./registry.ts";

interface Place {
  readonly key: string;
  readonly target?: string;
}
interface Saved extends Place {
  readonly block: string;
}

function isSaved(value: unknown): value is Saved {
  return (
    isRecord(value) &&
    typeof value.key === "string" &&
    typeof value.block === "string" &&
    /^block:[\w-]+$/.test(value.block) &&
    (value.target === undefined || typeof value.target === "string")
  );
}

/** Only identifiers, never a command. The package rebuilds the program from the current session and settings. */
export class SavedPanes {
  readonly #file: string;
  readonly #anchor: string;
  readonly #warn: (message: string) => void;

  private constructor(file: string, anchor: string, warn: (message: string) => void) {
    this.#file = file;
    this.#anchor = anchor;
    this.#warn = warn;
  }

  static for(
    plugin: PackageIdentity,
    ctx: Pick<ExtensionContext, "mode" | "sessionManager" | "ui">,
  ): SavedPanes | undefined {
    const anchor = process.env.REX_BLOCK?.trim();
    if (ctx.mode !== "tui" || !anchor?.startsWith("block:")) return undefined;
    const session = ctx.sessionManager.getSessionId();
    if (!session) return undefined;
    const name = hash("sha256", JSON.stringify([session, anchor]));
    const file = join(dataDirectory(getAgentDir(), plugin), "rex", name + ".json");
    const { ui } = ctx;
    return new SavedPanes(file, anchor, (message) => ui.notify(message, "warning"));
  }

  get pending(): boolean {
    return existsSync(this.#file);
  }

  #read(): Saved[] {
    const { panes } = readJsonRecord(this.#file);
    return Array.isArray(panes) ? panes.filter(isSaved) : [];
  }

  #write(panes: Saved[]): void {
    const warn = (error: unknown) => this.#warn("Could not save Rex panes: " + errorMessage(error));
    // A pane that ends with Pi leaves its record, and not every session is resumed.
    if (panes.length && !this.pending) void sweepRecords(dirname(this.#file)).catch(warn);
    try {
      if (panes.length) writeJsonAtomic(this.#file, { panes });
      else rmSync(this.#file, { force: true });
    } catch (error) {
      warn(error);
    }
  }

  mark(place: Place): PaneMark {
    return {
      save: (block: string) => {
        const others = this.#read().filter((p) => p.key !== place.key && p.block !== block);
        this.#write([...others, { ...place, block }]);
      },
      forget: (block: string) => this.forget(block),
    };
  }

  forget(block: string): void {
    const panes = this.#read();
    const next = panes.filter((p) => p.block !== block);
    if (panes.length !== next.length) this.#write(next);
  }

  async discard(rex: RexClient, block: string): Promise<void> {
    if (rex.block !== this.#anchor || !this.#read().some((pane) => pane.block === block)) return;
    if (await isLeftOver(rex, block, undefined, "again")) await rex.run(["block", "close", block]);
    this.forget(block);
  }

  /** A missing block was closed on purpose. A block still in our strip survived a reload, not a restart. */
  async leftovers(rex: RexClient): Promise<Saved[]> {
    if (rex.block !== this.#anchor || !this.pending || !(await rex.current())) return [];
    const present = presentBlocks(await rex.view());
    const found = await Promise.all(
      this.#read().map(async (pane) => {
        const { block } = pane;
        if (rex.owns(block)) return;
        if (present.has(block) && (await isLeftOver(rex, block))) return pane;
        this.forget(block);
      }),
    );
    return found.filter((entry) => entry !== undefined);
  }
}
