import type {
  AgentEndEvent,
  AgentSettledEvent,
  ExtensionContext,
  InputEvent,
  InputEventResult,
  ModelSelectEvent,
  SessionBeforeCompactEvent,
  SessionBeforeCompactResult,
  SessionBeforeForkEvent,
  SessionShutdownEvent,
  SessionStartEvent,
  SessionTreeEvent,
} from "@earendil-works/pi-coding-agent";
import { accountSessionKey } from "../accounts/account.ts";
import type { AgyCli } from "../agy/cli.ts";
import { parsePromptCommand } from "../agy/commands.ts";
import { updateAgyDaily } from "../agy/updater.ts";
import type { McpBridge } from "../bridge/bridge.ts";
import { cancelDialogs } from "../dialogs/queue.ts";
import type { AgyEvent } from "../entries.ts";
import { MAX_HISTORY_IMAGES } from "../history/digest.ts";
import { hasChip } from "../kit/prompt.ts";
import type { SavedPanes } from "../kit/rex/saved.ts";
import { errorMessage } from "../kit/text.ts";
import type { QuotaTracker } from "../metrics/quota.ts";
import type { UsageReports } from "../metrics/usage-reports.ts";
import type { ModelCatalog } from "../models/catalog.ts";
import type { AgyPanes } from "../panes/panes.ts";
import { piSessionIdOf } from "../sessions/active.ts";
import { currentConversation } from "../sessions/binding.ts";
import type { SessionStore } from "../sessions/store.ts";
import type { TurnDisplay } from "../transcript/display.ts";
import type { ActivityWidget } from "../transcript/widget.ts";
import type { AgyCommands } from "./agy-commands.ts";
import type { BackgroundReplies } from "./background.ts";
import { Compactions, type CompactionOptions } from "./compaction.ts";
import type { Conversations } from "./conversations.ts";
import { SessionForks, type ForkOptions } from "./forks.ts";
import { Prewarm, type PrewarmOptions } from "./prewarm.ts";
import type { PendingQuestions } from "./questions.ts";
import { Steering, type SteeringOptions } from "./steering.ts";
import type { Swarms } from "./swarms.ts";

export type SessionParts = CompactionOptions &
  ForkOptions &
  PrewarmOptions &
  SteeringOptions & {
    readonly cli: AgyCli;
    readonly catalog: Pick<ModelCatalog, "relist">;
    readonly store: SessionStore;
    readonly bridge: McpBridge;
    readonly conversations: Conversations;
    readonly usage: UsageReports;
    readonly quota: QuotaTracker;
    readonly display: TurnDisplay;
    readonly widget: ActivityWidget;
    readonly background: BackgroundReplies;
    readonly questions: PendingQuestions;
    readonly commands: AgyCommands;
    readonly swarms: Swarms;
    readonly panes: AgyPanes;
    dispose(options: { readonly preserveForReload: boolean }): Promise<void>;
  };

export class SessionEvents {
  readonly #parts: SessionParts;
  readonly #steering: Steering;
  readonly #forks: SessionForks;
  readonly #compactions: Compactions;
  readonly #prewarm: Prewarm;

  constructor(parts: SessionParts) {
    this.#parts = parts;
    this.#steering = new Steering(parts);
    this.#forks = new SessionForks(parts);
    this.#compactions = new Compactions(parts, (ctx) => this.#writeHeld(ctx));
    this.#prewarm = new Prewarm(parts);
  }

  async started({ reason }: SessionStartEvent, ctx: ExtensionContext, saved: SavedPanes | undefined): Promise<void> {
    const { background, usage, swarms, bridge } = this.#parts;
    const id = piSessionIdOf(ctx);
    background.flush(id);
    usage.flush(id, ctx);
    if (reason === "new" || reason === "resume" || reason === "fork") await this.#leave(id);
    const { panes, host } = this.#parts;
    void panes.restore(ctx, saved).catch((error: unknown) => {
      if (host.session.is(id))
        host.session.notify("Could not restore the Swarm board: " + errorMessage(error), "warning");
    });
    if (reason === "fork") await this.#forks.apply(ctx);
    else swarms.settle(id);
    if (ctx.mode === "tui") void this.#updateAgy();
    if (!this.#isOnAgy(ctx)) return;
    void bridge.ready();
    // Where the account's quota stands before the session's work, to know what the session used.
    this.#trackQuota(ctx);
    // After every other handler: Pi's MCP extension turns codemode on in its own, and a carrier made before lacks tools.
    setImmediate(() => this.#prewarmNow(ctx));
  }

  async beforeSwitch(ctx: ExtensionContext): Promise<void> {
    this.#forks.forget();
    await this.#leave(piSessionIdOf(ctx));
  }

  beforeFork(event: SessionBeforeForkEvent, ctx: ExtensionContext): void {
    this.#forks.plan(event, ctx);
  }

  async input(event: InputEvent, ctx: ExtensionContext): Promise<InputEventResult> {
    this.#parts.background.flush(piSessionIdOf(ctx));
    this.#parts.swarms.seen();
    return (await this.#commandWhileBusy(event, ctx)) ?? this.#steering.input(event, ctx);
  }

  /** Steered into a turn, or beside other messages out of Pi's queue, a command would be text. */
  async #commandWhileBusy(
    { text, images, streamingBehavior }: InputEvent,
    ctx: ExtensionContext,
  ): Promise<InputEventResult | undefined> {
    const { commands, host } = this.#parts;
    if (!streamingBehavior || !this.#isOnAgy(ctx) || hasChip(text) || !parsePromptCommand(text)) return undefined;
    try {
      await commands.run(text, ctx, images);
    } catch (error) {
      host.session.notify(errorMessage(error), "warning");
    }
    return { action: "handled" };
  }

  modelSelected({ model, source }: ModelSelectEvent, ctx: ExtensionContext): void {
    const { accounts, bridge, widget, store, host } = this.#parts;
    if (!accounts.has(model.provider)) {
      widget.clear();
      return;
    }
    if (source === "restore") return;
    void bridge.ready();
    if (ctx.isIdle()) this.#prewarmNow(ctx);
    const isKnown = currentConversation(store.get(accountSessionKey(piSessionIdOf(ctx), model.provider))) !== undefined;
    const hasMessages = ctx.sessionManager.getEntries().some(({ type }) => type === "message");
    if (isKnown || !hasMessages) return;
    host.session.notify(
      `Switched to ${model.name} (${model.provider}). Its next turn gets this session's history: up to 150 kB of text and the newest ${MAX_HISTORY_IMAGES} images, and the path of a file with all of the text when that is longer.`,
    );
  }

  /** Pi has stored the turn before by now, so what that held back follows its reply. */
  turnStarted(ctx: ExtensionContext): void {
    this.#writeHeld(ctx);
  }

  beforeCompact(
    event: SessionBeforeCompactEvent,
    ctx: ExtensionContext,
  ): Promise<SessionBeforeCompactResult | undefined> {
    return this.#compactions.before(event, ctx);
  }

  compactFailed(): void {
    this.#compactions.failed();
  }

  compacted(ctx: ExtensionContext): void {
    const id = piSessionIdOf(ctx);
    this.#parts.swarms.settle(id);
    this.#parts.conversations.startOver(id);
    this.#parts.questions.forget(id);
  }

  async agentEnded(event: AgentEndEvent, ctx: ExtensionContext): Promise<void> {
    const { turns, swarms, widget, questions, usage } = this.#parts;
    const id = piSessionIdOf(ctx);
    this.#writeHeld(ctx);
    // An error or an abort can leave AGY waiting for a tool of Pi's.
    await turns.callOff(id, "Pi agent turn ended");
    if (swarms.settle(id)) widget.clearTools();
    else widget.clear();
    questions.runEnded(event, ctx);
    // Without a terminal Pi may end now, before anyone looks again at what AGY's agents did.
    if (ctx.mode !== "tui") usage.sweep();
  }

  /** Pi is idle, and takes a new prompt only now. */
  async agentSettled({ aborted }: AgentSettledEvent, ctx: ExtensionContext): Promise<void> {
    const { commands, questions } = this.#parts;
    const id = piSessionIdOf(ctx);
    this.#trackQuota(ctx);
    if (aborted) {
      commands.stopped(id);
      questions.forget(id);
    } else if (await questions.ask(ctx)) return;
    await commands.runNext(ctx);
  }

  /** The user went to another branch, which AGY's conversations do not have: the next turn begins new ones with it. */
  async treeChanged({ newLeafId, oldLeafId }: SessionTreeEvent, ctx: ExtensionContext): Promise<void> {
    if (newLeafId === oldLeafId) return;
    const { turns, conversations, swarms, widget } = this.#parts;
    const id = piSessionIdOf(ctx);
    await turns.callOff(id, "Pi session tree navigation");
    const isSwarmWorking = swarms.settle(id);
    conversations.startOver(id);
    if (!isSwarmWorking) await this.#leave(id);
    this.#forgetPlans(id);
    widget.clearTools();
  }

  async shutdown({ reason }: SessionShutdownEvent, ctx: ExtensionContext): Promise<void> {
    if (ctx.hasUI) cancelDialogs(ctx.ui);
    const { display, widget, turns, conversations, store, dispose } = this.#parts;
    const id = piSessionIdOf(ctx);
    display.flush(id);
    widget.clear();
    if (reason === "quit" || reason === "reload") {
      await dispose({ preserveForReload: reason === "reload" });
      return;
    }
    // AGY's processes stay warm for the next session.
    await turns.callOff(id, `Pi session ${reason}`);
    for (const binding of conversations.of(id)) conversations.close(binding);
    await this.#leave(id);
    store.flush();
  }

  /** Forgets every conversation of a session, or of all: the next turn begins a new one. */
  async unbind(piSessionId?: string): Promise<void> {
    const { conversations } = this.#parts;
    conversations.forget(piSessionId);
    await this.#leave(piSessionId);
  }

  /** Nothing that belongs to a conversation stays on the screen or is still to come. */
  async #leave(piSessionId?: string): Promise<void> {
    const { widget, swarms, panes } = this.#parts;
    this.#forgetPlans(piSessionId);
    swarms.stop();
    widget.clear();
    await panes.closeConversation();
  }

  #forgetPlans(piSessionId?: string): void {
    this.#parts.questions.forget(piSessionId);
    this.#parts.commands.forget(piSessionId);
  }

  #writeHeld(ctx: ExtensionContext): readonly AgyEvent[] {
    const { display, usage } = this.#parts;
    const id = piSessionIdOf(ctx);
    const written = display.flush(id);
    usage.flush(id, ctx);
    return written;
  }

  #isOnAgy({ model }: ExtensionContext): boolean {
    return this.#parts.accounts.has(model?.provider);
  }

  #prewarmNow(ctx: ExtensionContext): void {
    try {
      this.#prewarm.start(ctx);
    } catch {
      // The session is over already.
    }
  }

  /** AGY's server books the work shortly after it; runs without a terminal end too soon for that. */
  #trackQuota(ctx: ExtensionContext): void {
    const { settings, quota } = this.#parts;
    const accountId = ctx.model?.provider;
    if (ctx.mode !== "tui" || process.env.PI_OFFLINE || !settings.get("quota.track")) return;
    if (accountId && this.#isOnAgy(ctx)) quota.schedule(accountId, piSessionIdOf(ctx));
  }

  async #updateAgy(): Promise<void> {
    const { settings, cli, catalog, host } = this.#parts;
    if (!settings.get("agy.update")) return;
    const result = await updateAgyDaily(cli);
    if (!result?.updated) return;
    await catalog.relist();
    host.session.notify(
      `AGY updated from ${result.from ?? "an earlier release"} to ${result.to ?? "the latest release"}. New turns use it; AGY processes that are still working move over once idle.`,
    );
  }
}
