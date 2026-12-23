import type { Accounts } from "../accounts/accounts.ts";
import type { AccountProviders } from "../accounts/providers.ts";
import type { AgyCli } from "../agy/cli.ts";
import { McpBridge } from "../bridge/bridge.ts";
import { PermissionGate } from "../dialogs/permissions.ts";
import { AGY_ENTRY_TYPE } from "../entries.ts";
import type { PiHost } from "../host.ts";
import { PiMetrics } from "../metrics/pi-metrics.ts";
import { QuotaTracker } from "../metrics/quota.ts";
import { UsageReports } from "../metrics/usage-reports.ts";
import type { ModelCatalog } from "../models/catalog.ts";
import { AgyPanes } from "../panes/panes.ts";
import { AcpPool } from "../pool/pool.ts";
import { SessionStore } from "../sessions/store.ts";
import type { AgySettings } from "../settings.ts";
import { Timer } from "../system/timer.ts";
import { TelemetryReaders } from "../telemetry/readers.ts";
import { TurnDisplay } from "../transcript/display.ts";
import { ActivityWidget } from "../transcript/widget.ts";
import { AntigravityProvider } from "../turns/provider.ts";
import { AgyCommands } from "./agy-commands.ts";
import { BackgroundReplies } from "./background.ts";
import { ConversationEvents } from "./conversation-events.ts";
import { Conversations } from "./conversations.ts";
import { modelOnlyTools } from "./prewarm.ts";
import { PendingQuestions } from "./questions.ts";
import { SessionEvents, type SessionParts } from "./session-events.ts";
import { Swarms } from "./swarms.ts";

const QUOTA_TIMEOUT_MS = 45_000;
/** How long a runtime waits for the reloaded extension. Without the package nobody would come, and agy would run on. */
const ADOPTION_MS = 15_000;

export interface RuntimeBase {
  readonly host: PiHost;
  readonly settings: AgySettings;
  readonly accounts: Accounts;
  readonly cli: AgyCli;
  readonly catalog: ModelCatalog;
  readonly providers: AccountProviders;
}

/** Everything that works for AGY in this Pi process. It goes on across sessions and reloads, so that AGY stays warm. */
export class Runtime implements SessionParts {
  readonly host: PiHost;
  readonly settings: AgySettings;
  readonly accounts: Accounts;
  readonly cli: AgyCli;
  readonly catalog: ModelCatalog;
  readonly providers: AccountProviders;
  readonly store = new SessionStore();
  readonly bridge = new McpBridge();
  readonly telemetry: TelemetryReaders;
  readonly usage: UsageReports;
  readonly quota: QuotaTracker;
  readonly widget: ActivityWidget;
  readonly display: TurnDisplay;
  readonly pool: AcpPool;
  readonly conversations: Conversations;
  readonly turns: AntigravityProvider;
  readonly background: BackgroundReplies;
  readonly questions: PendingQuestions;
  readonly commands: AgyCommands;
  readonly panes: AgyPanes;
  readonly swarms: Swarms;
  readonly events: SessionEvents;
  #metrics: PiMetrics;
  readonly #adoption = new Timer();
  readonly #onEnd: () => void;

  constructor(base: RuntimeBase, onEnd: () => void) {
    const { host, settings, accounts, cli, catalog, providers } = base;
    this.host = host;
    this.settings = settings;
    this.accounts = accounts;
    this.cli = cli;
    this.catalog = catalog;
    this.providers = providers;
    this.#onEnd = onEnd;
    this.#metrics = new PiMetrics(host.pi.events);
    this.telemetry = new TelemetryReaders(accounts);
    this.usage = new UsageReports({
      session: host.session,
      readerFor: (accountId) => this.telemetry.for(accountId),
      observe: (observation) => this.#metrics.observe(observation),
    });
    this.quota = new QuotaTracker({
      fetch: (accountId) => this.#readQuota(accountId),
      report: (observation) => this.#metrics.reportQuota(observation),
      catalog: () => catalog.entries,
    });
    this.widget = new ActivityWidget(host.session);
    this.display = new TurnDisplay(this.widget, (event) =>
      host.session.read(() => host.pi.appendEntry(AGY_ENTRY_TYPE, event)),
    );
    this.questions = new PendingQuestions(host);
    this.commands = new AgyCommands(this);
    this.panes = new AgyPanes(this);
    const listener = new ConversationEvents({
      host,
      store: this.store,
      gate: new PermissionGate(host.session, settings),
      commands: this.commands,
      conversations: { holding: (id) => this.conversations.holding(id) },
      background: { push: (conversation, event) => this.background.push(conversation, event) },
    });
    this.pool = new AcpPool({ settings, accounts, cli, bridge: this.bridge, listener });
    this.conversations = new Conversations(this.store, this.pool);
    this.swarms = new Swarms(this);
    this.turns = new AntigravityProvider({
      settings,
      catalog,
      store: this.store,
      pool: this.pool,
      bridge: this.bridge,
      telemetry: this.telemetry,
      usage: this.usage,
      active: host.session,
      modelOnlyTools: () => modelOnlyTools(host),
      listener: {
        show: (piSessionId, event) => this.display.show(piSessionId, event),
        silence: (silence) => this.widget.showSilence(silence),
        swarm: (piSessionId, conversation) => this.swarms.started(piSessionId, conversation),
        asked: (piSessionId, questions) => this.questions.add(piSessionId, questions),
      },
    });
    this.background = new BackgroundReplies(this);
    this.events = new SessionEvents(this);
  }

  /** The extension was loaded for another session, or again, and goes on with this runtime. */
  adopt(): void {
    this.#adoption.stop();
    this.#metrics = new PiMetrics(this.host.pi.events);
  }

  /** Each step stands alone: a pane that cannot be closed must not leave AGY's processes running. */
  readonly dispose = async ({ preserveForReload }: { readonly preserveForReload: boolean }): Promise<void> => {
    this.#adoption.stop();
    this.swarms.stop();
    if (preserveForReload) {
      this.store.flush();
      this.#adoption.after(ADOPTION_MS, () => void this.dispose({ preserveForReload: false }));
      return;
    }
    this.background.dispose();
    this.bridge.failPendingCalls("Antigravity shutting down");
    await Promise.allSettled([this.panes.closeAll(), this.pool.dispose(), this.bridge.close()]);
    this.store.flush();
    this.usage.dispose();
    this.quota.dispose();
    this.telemetry.dispose();
    this.#onEnd();
  };

  async #readQuota(accountId: string): Promise<string | undefined> {
    const account = this.accounts.find(accountId);
    if (!account) return undefined;
    const { code, stdout } = await this.cli.run(["usage", "--json"], {
      env: account.environment(),
      timeoutMs: QUOTA_TIMEOUT_MS,
    });
    return code === 0 ? stdout.trim() || undefined : undefined;
  }
}
