import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { MetricsEngine } from "../engine/engine.ts";
import { IDENTITY } from "../identity.ts";
import { isChildAgent } from "../kit/child-agent.ts";
import { UsageError } from "../kit/command/hub.ts";
import { lazy } from "../kit/lazy.ts";
import { JobQueue } from "../kit/process-state.ts";
import type { Exec, RexClient } from "../kit/rex/client.ts";
import { SavedPanes } from "../kit/rex/saved.ts";
import { SessionUi } from "../kit/session-ui.ts";
import { errorMessage } from "../kit/text.ts";
import type { DashboardSource } from "../protocol/questions.ts";
import type { MetricsSettings } from "../settings.ts";
import type { DashboardWindow } from "./window.ts";

const dashboardFeed = lazy(() => import("../engine/dashboard-feed.ts"), "tui");
const rexClient = lazy(() => import("../kit/rex/client.ts"), "tui");
const rexWindow = lazy(() => import("./rex-window.ts"), "tui");
const overlayWindow = lazy(() => import("./overlay-window.ts"), "tui");

export const DASHBOARD_NEEDS_TERMINAL =
  "The dashboard needs Pi's interactive terminal; /metrics and /metrics details work here.";
const CLOSED = "Pi Metrics side-pane closed.";
const NOT_CLOSED =
  "Rex did not close the Pi Metrics side-pane. Run /metrics pane close to try again, or close it in Rex.";
const USAGE = "Usage: /metrics pane [open|close|toggle|focus|ratio <20-70>|side <right|left|below>]";

interface DashboardOptions {
  readonly engine: MetricsEngine;
  readonly store: MetricsSettings;
  readonly exec: Exec;
}

type PaneSide = ReturnType<typeof sideOf>;
type Action = (ctx: ExtensionContext, value: string) => Promise<string | undefined>;

const sideOf = (store: MetricsSettings) => store.get("pane.side");

const tell = (ctx: ExtensionContext, message: string | undefined): void => {
  if (message && ctx.hasUI) ctx.ui.notify(message, "info");
};

/**
 * The live dashboard: at most one window, in a Rex pane beside Pi or else over Pi. What opens, closes and moves it runs
 * one after another, so that nothing acts on a window that is still being opened.
 */
export class Dashboard {
  readonly #options: DashboardOptions;
  readonly #queue = new JobQueue();
  #source: DashboardSource | undefined;
  #saved: SavedPanes | undefined;
  #window: DashboardWindow | undefined;
  /** The side a command named for this session; the setting is for every one. */
  #side: PaneSide | undefined;
  /** How the last change of the width went. */
  #resized: Promise<boolean> = Promise.resolve(true);

  constructor(options: DashboardOptions) {
    this.#options = options;
    options.store.subscribe((keys) => {
      if (keys.includes("pane.side")) this.#side = undefined;
      if (keys.includes("pane.ratio")) this.#resized = this.#queue.run(() => this.#window?.resize(this.#share) ?? true);
    });
  }

  start(ctx: ExtensionContext): void {
    this.#saved = isChildAgent() ? undefined : SavedPanes.for(IDENTITY, ctx);
    const saved = this.#saved;
    if (!saved?.pending) return;
    const ui = new SessionUi();
    ui.attach(ctx);
    void this.#queue
      .run(async () => {
        const rex = (await rexClient()).RexClient.fromEnvironment(this.#options.exec);
        if (!rex || this.isOpen) return;
        const old = (await saved.leftovers(rex)).find(({ key }) => key === "dashboard");
        if (!old) return;
        try {
          this.#window = await this.#inRex(rex, await this.#feed(), false, old.block);
        } catch (error) {
          await saved.discard(rex, old.block);
          throw error;
        }
      })
      .catch((error: unknown) => ui.notify("Could not restore the dashboard: " + errorMessage(error), "warning"));
  }

  get isOpen(): boolean {
    return this.#window !== undefined && !this.#window.closed;
  }

  /** Runs `/metrics pane <words>`, or a shortcut for it. */
  async run([name = "open", value = ""]: readonly string[], ctx: ExtensionContext): Promise<void> {
    if (isChildAgent()) {
      tell(ctx, DASHBOARD_NEEDS_TERMINAL);
      return;
    }
    const action = Object.hasOwn(this.#actions, name) ? this.#actions[name] : undefined;
    if (!action) throw new UsageError(USAGE);
    tell(ctx, await action(ctx, value));
  }

  /** Settles once the pane is gone, also one that was still being opened; false when Rex could not close it. */
  close(): Promise<boolean> {
    return this.#queue.run(async () => (await this.#window?.close()) ?? true);
  }

  readonly #actions: Readonly<Record<string, Action>> = {
    open: (ctx) => this.#openCommand(ctx),
    on: (ctx) => this.#openCommand(ctx),
    right: (ctx) => this.#openCommand(ctx, "right"),
    left: (ctx) => this.#openCommand(ctx, "left"),
    below: (ctx) => this.#openCommand(ctx, "below"),
    close: () => this.#closeCommand(),
    off: () => this.#closeCommand(),
    toggle: (ctx) =>
      this.#queue.run(async () => {
        if (await this.#window?.alive()) return (await this.#window?.close()) ? CLOSED : NOT_CLOSED;
        const { kind } = await this.#open(ctx);
        return kind === "rex" ? "Pi Metrics live side-pane opened in Rex." : undefined;
      }),
    focus: (ctx) =>
      this.#queue.run(async () => {
        if (await this.#window?.focus()) return undefined;
        const { kind } = await this.#open(ctx, true);
        return kind === "rex" ? "Pi Metrics side-pane opened and focused." : undefined;
      }),
    ratio: async (_ctx, value) => {
      const { store } = this.#options;
      if (!store.setInput("pane.ratio", value)) throw new UsageError("Usage: /metrics pane ratio <20-70>");
      const ratio = `Pi Metrics side-pane ratio set to ${store.get("pane.ratio")}%.`;
      return (await this.#resized) ? ratio : `${ratio} Rex did not resize the open pane.`;
    },
    side: async (_ctx, value) => {
      const { store } = this.#options;
      if (!store.setInput("pane.side", value)) throw new UsageError("Usage: /metrics pane side <right|left|below>");
      return `Pi Metrics side-pane placement set to ${store.get("pane.side")}.`;
    },
  };

  get #share(): number {
    return this.#options.store.get("pane.ratio") / 100;
  }

  #openCommand(ctx: ExtensionContext, side = this.#side): Promise<string | undefined> {
    return this.#queue.run(async () => {
      this.#side = side;
      const { kind } = await this.#open(ctx);
      return kind === "rex" ? "Pi Metrics live side-pane open in Rex (1-6 tabs, q to close)." : undefined;
    });
  }

  async #closeCommand(): Promise<string> {
    return (await this.close()) ? CLOSED : NOT_CLOSED;
  }

  async #open(ctx: ExtensionContext, focus = false): Promise<DashboardWindow> {
    const open = this.#window;
    if (open && (await open.alive())) return open;
    if (open && !(await open.close())) throw new UsageError(NOT_CLOSED);
    const { engine, store } = this.#options;
    const source = await this.#feed();
    const rex = process.env.REX_BLOCK && (await rexClient()).RexClient.fromEnvironment(this.#options.exec);
    const pane =
      rex && (await rex.current()) ? await this.#inRex(rex, source, focus).catch(() => undefined) : undefined;
    this.#window =
      pane ??
      new (await overlayWindow()).OverlayWindow(ctx, { source, pi: engine.pi, closeKey: store.get("keys.dashboard") });
    return this.#window;
  }

  async #feed(): Promise<DashboardSource> {
    return (this.#source ??= new (await dashboardFeed()).DashboardFeed(this.#options.engine));
  }

  async #inRex(rex: RexClient, source: DashboardSource, focus: boolean, old?: string): Promise<DashboardWindow> {
    const { engine, store } = this.#options;
    const { RexWindow } = await rexWindow();
    const first = { side: this.#side ?? sideOf(store), share: this.#share };
    const { appearance } = engine.pi;
    const mark = this.#saved?.mark({ key: "dashboard" });
    return RexWindow.open({ rex, source, first, focus, appearance, old, mark });
  }
}
