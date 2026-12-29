import { hash } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { folderName } from "../artifacts/store.ts";
import { validSpot } from "../documents/spot.ts";
import type { SessionScope } from "../host/scope.ts";
import { IDENTITY } from "../identity.ts";
import { editJsonFile, isRecord, readJsonRecord, sweepRecords, writeJsonAtomic } from "../kit/json.ts";
import { dataDirectory } from "../kit/package.ts";
import { RexClient } from "../kit/rex/client.ts";
import { presentBlocks, sideOf, type Beside } from "../kit/rex/layout.ts";
import { processInfo } from "../kit/rex/processes.ts";
import { errorMessage } from "../kit/text.ts";
import type { MediaItem } from "./media.ts";

/** Where a viewer stands: what it takes to open one there again. */
export interface Stand extends Partial<Beside> {
  readonly place: "pane" | "dock" | "window";
  /** Over the whole screen instead of beside the chat. */
  readonly full?: boolean;
  /** The pane, where the terminal keeps its name over a restart. */
  readonly block?: string;
}

/** What a session had in view when it ended. */
export interface LeftView {
  readonly key: string;
  readonly title: string;
  /** The file on show, for one the session itself does not hold. */
  readonly path?: string | undefined;
  readonly link?: string;
  readonly stand: Stand;
  /** The place in the page, as the page itself describes it. */
  readonly spot?: unknown;
}

/** The Pi that has the session open. */
interface Owner {
  readonly pid: number;
  readonly started: number;
}

const OWNER = { pid: process.pid, started: performance.timeOrigin };
/** A computer that shuts down ends the viewer before Pi. One that crashed by itself is forgotten after this long. */
const FORGET_MS = 5000;
/** Two sources tell when a process began, and round differently. */
const CLOCK_MS = 60_000;
const PLACES: readonly unknown[] = ["pane", "dock", "window"];
const SIDES: readonly unknown[] = ["right", "left", "below", "above"];

/** The program in a waiting pane reads the same file: see pane/pi-viewer.mjs. */
const viewFolder = (agentDir: string): string => join(dataDirectory(agentDir, IDENTITY), "viewer");

/** A page of the model opens only as what the session says it is, never as a file of the user's. */
function fileOf(item: MediaItem): string | undefined {
  if (item.kind === "page") return item.generated ? undefined : item.path;
  if (item.kind === "card") return item.path;
  return item.kind === "picture" && item.data === undefined ? item.file : undefined;
}

/** Attachment numbers and picture indexes can repeat on other branches. They never grant access to a new file. */
export function matchesSaved(item: MediaItem, left: LeftView): boolean {
  return (
    item.key === left.key &&
    fileOf(item) === left.path &&
    (item.kind !== "link" || hash("sha256", item.href) === left.link)
  );
}

function standFrom(value: unknown): Stand | undefined {
  if (!isRecord(value) || !PLACES.includes(value.place)) return undefined;
  const { block, full, place, share, side } = value;
  return {
    place: place as Stand["place"],
    ...(full === true ? { full } : {}),
    ...(SIDES.includes(side) ? { side: side as Beside["side"] } : {}),
    ...(typeof share === "number" && share > 0 && share < 1 ? { share } : {}),
    ...(typeof block === "string" && /^block:[\w-]+$/.test(block) ? { block } : {}),
  };
}

function viewFrom({ key, path, link, spot, stand, title }: Record<string, unknown>): LeftView | undefined {
  const where = standFrom(stand);
  if (typeof key !== "string" || typeof title !== "string" || !where) return undefined;
  if (path !== undefined && (typeof path !== "string" || !isAbsolute(path) || path.includes("\0"))) return undefined;
  return {
    key,
    title,
    stand: where,
    ...(typeof link === "string" ? { link } : {}),
    spot: validSpot(spot) ? spot : undefined,
    ...(typeof path === "string" ? { path } : {}),
  };
}

/** Another process can have the number by now, after a restart of the computer at the latest. */
async function isRunning({ pid, started }: Owner): Promise<boolean> {
  if (pid === process.pid) return false;
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  const found = await processInfo(pid);
  return !found || Math.abs(found.started - started) < CLOCK_MS;
}

/** What the viewer of a session shows, in a file that exists exactly while something is in view. Only Pi writes it. */
export class SavedView {
  readonly #scope: SessionScope;
  #file: string | undefined;
  #now: LeftView | undefined;
  #forget: NodeJS.Timeout | undefined;
  #checking: Promise<void> | undefined;
  #shown = false;
  #failed = false;

  constructor(scope: SessionScope) {
    this.#scope = scope;
    const { sessionManager } = scope.ctx;
    // A session that is not saved cannot be resumed either.
    if (sessionManager.getSessionFile())
      this.#file = join(viewFolder(scope.agentDir), `${folderName(sessionManager.getSessionId())}.json`);
  }

  /** The pane the viewer is in now, where the terminal has a name for it. */
  get block(): string | undefined {
    return this.#now?.stand.block;
  }

  /** What was in view when this session ended. While another Pi has the session open, it is that one's alone. */
  async left(): Promise<LeftView | undefined> {
    const file = this.#file;
    if (!file) return undefined;
    void sweepRecords(dirname(file)).catch((error) => this.#warn(error));
    const record = readJsonRecord(file);
    const { pi } = record;
    if (isRecord(pi) && (await isRunning({ pid: Number(pi.pid), started: Number(pi.started) }))) {
      this.#file = undefined;
      return undefined;
    }
    // The user was faster, and has something else open by now.
    const left = viewFrom(record);
    if (this.#now || !left || !this.#scope.live) return undefined;
    // Two terminals can resume the same session before either has opened its viewer.
    try {
      editJsonFile(file, (current) => {
        if (JSON.stringify(current) !== JSON.stringify(record)) return;
        this.#now = left;
        return { pi: OWNER, ...left };
      });
    } catch (error) {
      this.#now = undefined;
      this.#warn(error);
    }
    if (!this.#now) this.#file = undefined;
    return this.#now;
  }

  /**
   * What is in view from now on; nothing once the user has hidden or closed it. `unasked` says that it ended although
   * nobody wanted that: it comes back if the session is ending as well.
   */
  keep(shown?: { readonly item: MediaItem; readonly stand: Stand }, unasked = false): void {
    clearTimeout(this.#forget);
    this.#shown = !!shown;
    this.#checking = undefined;
    if (shown) {
      const { item, stand } = shown;
      const { key, title } = item;
      const spot = this.#now && matchesSaved(item, this.#now) ? this.#now.spot : undefined;
      const source = item.kind === "link" ? { link: hash("sha256", item.href) } : { path: fileOf(item) };
      this.#now = { key, title, ...source, stand, spot };
      this.#write();
    } else if (unasked) {
      this.#checking = this.#checkPane();
      this.#forget = setTimeout(() => this.keep(), FORGET_MS).unref();
    } else {
      this.#now = undefined;
      if (this.#file) rmSync(this.#file, { force: true });
    }
  }

  /** The user has gone somewhere else in what is in view. */
  moved(key: string, spot: unknown): void {
    if (this.#now?.key !== key) return;
    this.#now = { ...this.#now, spot };
    this.#write();
  }

  /** A swap of equal panes never resizes either. Ask once more while the pane still stands. */
  beforeClose(): Promise<void> | undefined {
    return this.#shown ? this.#checkPane() : this.#checking;
  }

  async #checkPane(): Promise<void> {
    const block = this.block;
    const rex = block && RexClient.fromEnvironment(this.#scope.exec);
    if (!block || !rex) return;
    // The same hangup ends one pane and all of Rex. Only in the first case does Rex say the pane is gone.
    const view = await rex.view().catch(() => undefined);
    if (!view || this.#now?.stand.block !== block) return;
    if (!presentBlocks(view).has(block)) return this.keep();
    const side = sideOf(view, block, rex.block);
    if (side) this.#now = { ...this.#now, stand: { ...this.#now.stand, ...side } };
  }

  /** The session ends, and another Pi may resume it. */
  end(): void {
    clearTimeout(this.#forget);
    const session = this.#scope.ctx.sessionManager.getSessionFile();
    if (!this.#now) return;
    // Pi saves a session with its first message.
    if (session && existsSync(session)) this.#write(false);
    else this.keep();
  }

  #write(open = true): void {
    if (!this.#file) return;
    const pi = open ? OWNER : undefined;
    try {
      writeJsonAtomic(this.#file, { pi, ...this.#now });
    } catch (error) {
      this.#warn(error);
    }
  }

  #warn(error: unknown): void {
    if (!this.#failed) this.#scope.notify(errorMessage(error, "The viewer's place could not be saved."), "warning");
    this.#failed = true;
  }
}
