import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Accounts } from "../accounts/accounts.ts";
import { agyAppDataDir, agySwarmDir } from "../agy/files.ts";
import type { PiHost } from "../host.ts";
import { PROVIDER_ID } from "../identity.ts";
import type { UsageReports } from "../metrics/usage-reports.ts";
import type { AgyPanes, PaneConversation } from "../panes/panes.ts";
import { VIEWS } from "../panes/views.ts";
import { swarmEnded } from "../sessions/binding.ts";
import type { SessionStore } from "../sessions/store.ts";
import type { SettingsReader } from "../settings.ts";
import type { SwarmStatus } from "../swarm/status.ts";
import { SwarmWatch } from "../swarm/watch.ts";
import type { TelemetryReaders } from "../telemetry/readers.ts";
import type { ActivityWidget } from "../transcript/widget.ts";
import type { Conversations } from "./conversations.ts";

interface SwarmOptions {
  readonly host: PiHost;
  readonly settings: SettingsReader;
  readonly accounts: Pick<Accounts, "active">;
  readonly store: Pick<SessionStore, "list" | "patch">;
  readonly conversations: Pick<Conversations, "of">;
  readonly telemetry: Pick<TelemetryReaders, "for">;
  readonly usage: Pick<UsageReports, "swarmWorked">;
  readonly panes: Pick<AgyPanes, "view" | "close">;
  readonly widget: Pick<ActivityWidget, "clear" | "showCommand" | "showSwarm">;
}

interface Watched {
  readonly watch: SwarmWatch;
  hasBoard: boolean;
}

/** The Swarms of the session on the screen: their board beside Pi, the widget, and what their workers use. */
export class Swarms {
  readonly #options: SwarmOptions;
  readonly #watched = new Map<string, Watched>();

  constructor(options: SwarmOptions) {
    this.#options = options;
  }

  started(piSessionId: string, conversation: PaneConversation): void {
    this.#options.widget.showCommand("swarm");
    this.#watch(piSessionId, conversation);
    this.#openBoard(conversation);
  }

  /** The session is on the screen again: a Swarm that still works is watched again. */
  resume(piSessionId: string): void {
    for (const { id, accountId, status } of this.#active(piSessionId))
      if (status?.hasLiveWorkers) this.#watch(piSessionId, { id, accountId });
      else if (status) this.#ended(id);
  }

  /** A run has ended. A Swarm whose workers are done holds the session no longer; true when one still works. */
  runEnded(piSessionId: string): boolean {
    let isWorking = false;
    for (const { id, status } of this.#active(piSessionId))
      if (status?.hasLiveWorkers) isWorking = true;
      else this.#ended(id);
    return isWorking;
  }

  /** The user closes the board, and the session goes back to its normal conversation. */
  async close(piSessionId: string): Promise<boolean> {
    const isClosed = await this.#options.panes.close(VIEWS.board.key);
    for (const { id } of this.#active(piSessionId)) this.#ended(id);
    this.stop();
    return isClosed;
  }

  stop(): void {
    for (const { watch } of this.#watched.values()) watch.stop();
    this.#watched.clear();
    this.#options.widget.showSwarm(undefined);
  }

  #active(piSessionId: string): { id: string; accountId: string; status: SwarmStatus | undefined }[] {
    const { conversations, telemetry } = this.#options;
    return conversations
      .of(piSessionId)
      .flatMap(({ activeSwarmConvId: id, accountId = PROVIDER_ID }) =>
        id ? [{ id, accountId, status: telemetry.for(accountId).readSwarmStatus(id) }] : [],
      );
  }

  #watch(piSessionId: string, conversation: PaneConversation): void {
    const { id, accountId } = conversation;
    const known = this.#watched.get(id);
    if (known) {
      known.watch.look();
      return;
    }
    const { accounts, telemetry } = this.#options;
    const watch = new SwarmWatch({
      folder: agySwarmDir(id, accounts.active(accountId)?.appDataDir ?? agyAppDataDir()),
      read: () => telemetry.for(accountId).readSwarmStatus(id),
      onStatus: (status) => this.#seen(piSessionId, conversation, status),
    });
    this.#watched.set(id, { watch, hasBoard: false });
    watch.start();
  }

  #seen(piSessionId: string, conversation: PaneConversation, status: SwarmStatus): void {
    const { host, usage, widget } = this.#options;
    usage.swarmWorked(piSessionId, status, conversation.accountId ?? PROVIDER_ID);
    if (status.isSettled) {
      this.#ended(status.coordinatorId);
      // Between runs all that stands above the editor is the Swarm's.
      if (host.session.context?.isIdle()) widget.clear();
      else widget.showSwarm(undefined);
    } else if (status.members.length) {
      widget.showSwarm(status);
      this.#openBoard(conversation);
    }
  }

  #ended(coordinatorId: string): void {
    const { store } = this.#options;
    this.#watched.get(coordinatorId)?.watch.stop();
    this.#watched.delete(coordinatorId);
    for (const binding of store.list())
      if (binding.activeSwarmConvId === coordinatorId) store.patch(binding.piSessionId, swarmEnded(binding));
  }

  /** Once for each Swarm: a board the user closed stays closed. */
  #openBoard(conversation: PaneConversation): void {
    const { settings, host } = this.#options;
    const watched = this.#watched.get(conversation.id);
    const ctx = host.session.context;
    if (!watched || watched.hasBoard || !ctx || !settings.get("rex.swarmPane")) return;
    watched.hasBoard = true;
    void this.#showBoard(conversation, ctx);
  }

  async #showBoard(conversation: PaneConversation, ctx: Pick<ExtensionContext, "cwd" | "mode">): Promise<void> {
    const { panes, host } = this.#options;
    try {
      if (!(await panes.view(VIEWS.board, conversation, ctx, false)))
        host.session.notify(
          "AGY started a Swarm. In the Rex terminal its board opens beside Pi; /agy swarm web shows it in the browser.",
        );
    } catch {
      // The Swarm works without it, and /agy swarm board opens it.
    }
  }
}
