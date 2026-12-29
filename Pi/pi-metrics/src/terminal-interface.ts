import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Dashboard } from "./dashboard/dashboard.ts";
import type { MetricsEngine } from "./engine/engine.ts";
import { MetricsFooter } from "./footer/footer.ts";
import { IDENTITY } from "./identity.ts";
import type { PackageLifecycle } from "./kit/lifecycle/lifecycle.ts";
import { slash } from "./kit/package.ts";
import { showDetails } from "./reports/details.ts";
import { ACCOUNTS_MOVED, hasLeftoverAccounts, wordList, type MetricsSettings } from "./settings.ts";
import { ThinkingIndicator } from "./thinking/thinking-indicator.ts";

interface TerminalOptions {
  readonly pi: ExtensionAPI;
  readonly engine: MetricsEngine;
  readonly store: MetricsSettings;
  readonly lifecycle: PackageLifecycle;
  /** The context of Pi's latest event. */
  context(): ExtensionContext | undefined;
}

/** What somebody at a terminal sees of the metrics. A print, JSON or RPC run loads none of it. */
export class TerminalInterface {
  readonly footer: MetricsFooter;
  readonly thinking: ThinkingIndicator;
  readonly dashboard: Dashboard;
  readonly #options: TerminalOptions;

  constructor(options: TerminalOptions) {
    const { pi, engine, store, context } = options;
    this.#options = options;
    this.footer = new MetricsFooter(engine, context, () => {
      const ctx = context();
      if (ctx)
        void showDetails(engine, ctx, this.footer.host).catch((error: unknown) =>
          ctx.ui.notify(`Could not show metrics: ${String(error)}`, "error"),
        );
    });
    this.thinking = new ThinkingIndicator({
      enabled: () => store.get("thinking.indicator"),
      columns: () => this.footer.columns,
      words: () => wordList(store.get("thinking.words")),
    });
    this.dashboard = new Dashboard({ engine, store, exec: (...args) => pi.exec(...args) });
    store.subscribe((keys) => {
      const ctx = context();
      if (keys.includes("footer.collapsed") && this.footer.collapsed !== store.get("footer.collapsed"))
        this.footer.toggle();
      if (keys.includes("footer.enabled") && ctx) this.footer.setEnabled(ctx, this.#showsFooter);
      if (keys.includes("thinking.indicator") && !store.get("thinking.indicator")) this.thinking.stop();
    });
  }

  start(ctx: ExtensionContext): void {
    this.dashboard.start(ctx);
    this.footer.start(ctx, this.#showsFooter, this.#options.store.get("footer.collapsed"));
    // Pi can replace the session while npm is asked, and an error nobody catches would end Pi.
    void this.#announce(ctx).catch(() => undefined);
  }

  /** Ends the timers and the pane. */
  async stop(): Promise<void> {
    this.thinking.stop();
    await this.dashboard.close().catch(() => false);
  }

  get #showsFooter(): boolean {
    const { pi, store } = this.#options;
    return store.get("footer.enabled") && !pi.getFlag("metrics-no-footer");
  }

  /** An update, problems with the settings, and account channels an earlier release left behind. */
  async #announce(ctx: ExtensionContext): Promise<void> {
    const { store, lifecycle } = this.#options;
    const { product, version } = IDENTITY;
    const { previous } = lifecycle.log.start();
    const warnings = [...store.warnings, ...(hasLeftoverAccounts(store) ? [ACCOUNTS_MOVED] : [])];
    const help = `${slash(IDENTITY, "help")} lists every command; ${slash(IDENTITY, "settings")} every switch.`;
    const notes = [...(previous ? [`Updated from ${previous}. ${help}`] : []), ...warnings];
    if (notes.length)
      ctx.ui.notify([`${product} ${version}`, ...notes].join("\n"), warnings.length ? "warning" : "info");
    if (store.get("update.check")) await lifecycle.announceUpdate(ctx);
  }
}
