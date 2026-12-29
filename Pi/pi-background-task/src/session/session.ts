import { existsSync } from "node:fs";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { orUndefined } from "../async.ts";
import { IDENTITY } from "../identity.ts";
import { lazy } from "../kit/lazy.ts";
import type { SavedPanes } from "../kit/rex/saved.ts";
import type { SessionUi } from "../kit/session-ui.ts";
import type { TaskPanes } from "../panes/panes.ts";
import { storeFolder } from "../records/names.ts";
import { isLive } from "../records/task.ts";
import type { Settings } from "../settings.ts";
import type { TaskRegistry } from "../tasks/registry.ts";
import type { TaskSummary } from "../tasks/summary.ts";
import { STATUS_KEY } from "../transcript/entries.ts";
import type { OpenTasks } from "./open.ts";
import { startedProjects } from "./process.ts";

const openModule = lazy(() => import("./open.ts"));
const stopModule = lazy(() => import("./stop.ts"));
const savedModule = lazy(() => import("../kit/rex/saved.ts"), "tui");
const paneModule = lazy(() => import("../panes/attach.ts"));

interface SessionParts {
  readonly pi: Pick<ExtensionAPI, "sendMessage" | "exec">;
  readonly settings: Settings;
  readonly ui: SessionUi;
}

/** The background tasks of the session Pi shows. They open at the first use: most sessions start none. */
export class TaskSession {
  readonly #parts: SessionParts;
  #ctx: ExtensionContext | undefined;
  #saved: SavedPanes | undefined;
  #open: Promise<OpenTasks> | undefined;
  #panes: Promise<TaskPanes | undefined> | undefined;

  constructor(parts: SessionParts) {
    this.#parts = parts;
  }

  async start(ctx: ExtensionContext): Promise<void> {
    await this.#leave();
    this.#ctx = ctx;
    if (ctx.mode === "tui" && process.env.REX_BLOCK) this.#saved = (await savedModule()).SavedPanes.for(IDENTITY, ctx);
    const open = await this.#found();
    if (!this.#saved) return;
    const isPending = this.#saved.pending;
    if (!isPending && !startedProjects().size) return;
    const panes = await this.panes();
    panes?.follow();
    if (isPending)
      void panes?.restore(
        (id) => open?.registry.forPane(id),
        () => ctx === this.#ctx,
      );
  }

  async tasks(): Promise<TaskRegistry> {
    return (await this.#opened()).registry;
  }

  panes(): Promise<TaskPanes | undefined> {
    const saved = this.#saved;
    this.#panes ??= paneModule().then(({ panesBesidePi }) =>
      panesBesidePi({
        ...this.#parts,
        saved,
        changed: () => void this.#current().then((open) => open?.tray?.refresh()),
      }),
    );
    return this.#panes;
  }

  async newest(): Promise<void> {
    await (await this.#opened()).tray?.newest();
  }

  async sent(): Promise<void> {
    if (this.#open) (await this.#current())?.tray?.sent();
  }

  async settled(): Promise<void> {
    await (await this.#current())?.notices.settled();
  }

  async moved(): Promise<void> {
    // Why a project's tasks cannot be used was said when the session started.
    const open = await orUndefined(this.#found());
    open?.registry.refreshBranch();
    await open?.notices.catchUp();
  }

  /** Only quitting Pi stops its tasks; they run on through /reload, /new and /resume. */
  async end(quit: boolean): Promise<void> {
    (await this.#current())?.notices.dispose();
    if (quit) await orUndefined(this.#stopStarted(true));
    if (this.#ctx?.mode === "rpc") this.#parts.ui.status(STATUS_KEY, undefined);
    await this.#leave();
  }

  /** For an uninstall: stops every task of this Pi, or fails and leaves them under control. */
  async stopEverything(): Promise<void> {
    await this.#stopStarted(false);
    await (await this.panes())?.closeAll();
    await this.#leave();
  }

  /** A Pi that started no task has nothing to stop, and asking tmux would start two processes. */
  async #stopStarted(quit: boolean): Promise<void> {
    if (startedProjects().size) await (await stopModule()).stopStartedTasks(await this.#current(), quit);
  }

  async #current(): Promise<OpenTasks | undefined> {
    return this.#open && orUndefined(this.#open);
  }

  async #found(): Promise<OpenTasks | undefined> {
    const used = this.#open || (this.#ctx && existsSync(storeFolder(this.#ctx.cwd)));
    return used ? this.#opened() : undefined;
  }

  #opened(): Promise<OpenTasks> {
    const { pi, ui, settings } = this.#parts;
    const ctx = this.#ctx;
    if (!ctx) return Promise.reject(new Error("Background tasks are not available: Pi has no session open"));
    this.#open ??= openModule()
      .then(({ OpenTasks }) =>
        OpenTasks.open({
          pi,
          ui,
          ctx,
          settings,
          panes: () => this.#panesIfRoom(),
          started: (task) => this.#show(task, ctx),
        }),
      )
      .catch((error: unknown) => {
        // The next use tries again, such as after a chmod of the project's folder.
        this.#open = undefined;
        throw error;
      });
    return this.#open;
  }

  async #leave(): Promise<void> {
    const open = this.#current();
    this.#open = undefined;
    this.#ctx = undefined;
    this.#panes = undefined;
    this.#saved = undefined;
    (await open)?.dispose();
  }

  /** On a phone, keep Pi's task row and panel. An explicit /bg panes command still takes precedence. */
  async #panesIfRoom(): Promise<TaskPanes | undefined> {
    const { columns, rows } = process.stdout;
    return columns < 64 || rows < 20 ? undefined : this.panes();
  }

  #show(task: TaskSummary, { mode }: ExtensionContext): void {
    if (mode !== "tui" || !isLive(task.status) || !this.#parts.settings.get("rex.panes")) return;
    void orUndefined(this.#panesIfRoom().then((panes) => panes?.open(task)));
  }
}
