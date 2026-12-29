import {
  getAgentDir,
  type ExtensionAPI,
  type ExtensionContext,
  type MessageUpdateEvent,
  type ProviderStreamEvent,
  type ToolExecutionEndEvent,
} from "@earendil-works/pi-coding-agent";
import type { KeyId } from "@earendil-works/pi-tui";
import { MetricsEngine } from "./engine/engine.ts";
import { SessionWriter } from "./engine/session-writer.ts";
import { AgentWatch } from "./feeds/agent-watch.ts";
import { ExtensionBus } from "./feeds/extension-bus.ts";
import type { ParentReporter } from "./feeds/parent-reporter.ts";
import { IDENTITY } from "./identity.ts";
import type { CommandHub } from "./kit/command/hub.ts";
import { isRecord } from "./kit/json.ts";
import { lazy } from "./kit/lazy.ts";
import { PackageLifecycle } from "./kit/lifecycle/lifecycle.ts";
import { SettingsStore } from "./kit/settings/store.ts";
import { ActivityRecorder } from "./recording/activity-recorder.ts";
import { StoredTurns } from "./recording/stored-turns.ts";
import { SETTINGS, type MetricsSettings } from "./settings.ts";
import type { TerminalInterface } from "./terminal-interface.ts";
import { isPlaceholder } from "./usage/billing.ts";
import { contextTokens } from "./usage/totals.ts";

const terminalInterface = lazy(() => import("./terminal-interface.ts"), "tui");
const commands = lazy(() => import("./commands.ts"));
const summaries = lazy(() => import("./reports/summary.ts"));
const parentReporter = lazy(() => import("./feeds/parent-reporter.ts"));

/** An SDK program can dispose a session before the last event of its activity arrives, with a context that only throws. */
function isUsable(ctx: ExtensionContext): boolean {
  try {
    return Boolean(ctx.mode);
  } catch {
    return false;
  }
}

/** Hands Pi's events, the shortcuts and the /metrics command to the parts they concern. */
class MetricsExtension {
  readonly #pi: ExtensionAPI;
  readonly #agentDir = getAgentDir();
  readonly #store: MetricsSettings;
  readonly #lifecycle: PackageLifecycle;
  readonly #engine: MetricsEngine;
  readonly #writer: SessionWriter;
  readonly #recorder: ActivityRecorder;
  readonly #bus: ExtensionBus;
  readonly #agents: AgentWatch;
  readonly #turns = new StoredTurns();
  /** Undefined in a run without one. */
  #terminal: TerminalInterface | undefined;
  /** Undefined unless a command of another Pi started this one. */
  #parent: ParentReporter | undefined;
  #hub: CommandHub | undefined;
  #ctx: ExtensionContext | undefined;
  /** After an uninstall, a package loaded with -e stays loaded until Pi restarts, and must do nothing. */
  #uninstalled = false;
  /** A command that is still being loaded when its session ends must open nothing. */
  #ended = false;

  constructor(pi: ExtensionAPI) {
    const agentDir = this.#agentDir;
    const context = (): ExtensionContext | undefined => this.#ctx;
    const store = new SettingsStore(SETTINGS, { agentDir, identity: IDENTITY }).load();
    const engine = new MetricsEngine(pi, agentDir);
    const writer = new SessionWriter(pi, engine, () => this.#repaint());
    this.#pi = pi;
    this.#store = store;
    this.#engine = engine;
    this.#writer = writer;
    this.#lifecycle = new PackageLifecycle(pi, agentDir, IDENTITY);
    this.#recorder = new ActivityRecorder({
      engine,
      writer,
      repaint: () => this.#repaint(),
      keepsSamples: () => store.get("recording.samples"),
    });
    this.#agents = new AgentWatch({
      engine,
      writer,
      context,
      working: () => this.#recorder.busy,
      watched: () => this.#terminal?.dashboard.isOpen ?? false,
      changed: () => this.#repaint(),
    });
    this.#bus = new ExtensionBus({
      events: pi.events,
      engine,
      writer,
      context,
      received: () => {
        this.#agents.watchSessions();
        this.#repaint();
      },
    });
  }

  register(): void {
    const pi = this.#pi;
    this.#bus.attach();
    pi.registerFlag("metrics-no-footer", {
      description: "Record Pi Metrics without replacing the footer",
      type: "boolean",
      default: false,
    });
    pi.registerFlag("metrics-summary", {
      description: "End a print or JSON run with a Pi Metrics summary on stderr",
      type: "boolean",
      default: false,
    });
    this.#registerShortcuts();
    this.#registerCommand();
    this.#followSession();
    this.#followActivity();
    this.#followTools();
  }

  #repaint(): void {
    this.#terminal?.footer.repaint();
  }

  /** pi.on for handlers that get the latest context set, and rest after an uninstall. */
  readonly #on = ((name: string, handle: (event: unknown, ctx: ExtensionContext) => unknown): void => {
    const guarded = (event: unknown, ctx: ExtensionContext): unknown => {
      if (this.#uninstalled) return undefined;
      this.#ctx = ctx;
      return handle(event, ctx);
    };
    this.#pi.on(name as "session_start", guarded as () => void);
  }) as ExtensionAPI["on"];

  #registerShortcuts(): void {
    const register = (key: string, description: string, act: (ctx: ExtensionContext) => unknown): void => {
      if (!key) return;
      this.#pi.registerShortcut(key as KeyId, {
        description,
        handler: async (ctx) => {
          if (!this.#uninstalled) await act(ctx);
        },
      });
    };
    register(this.#store.get("keys.footer"), "Collapse/expand the Metrics footer", () =>
      this.#terminal?.footer.toggle(),
    );
    register(this.#store.get("keys.dashboard"), "Toggle the live Pi Metrics dashboard side-pane", (ctx) =>
      this.#terminal?.dashboard.run(["toggle"], ctx),
    );
  }

  #registerCommand(): void {
    const hub = async (): Promise<CommandHub> =>
      (this.#hub ??= (await commands()).metricsCommands({
        store: this.#store,
        lifecycle: this.#lifecycle,
        engine: this.#engine,
        terminal: () => this.#terminal,
        stop: () => this.#stopBackground(),
        retire: () => this.#retire(),
      }));
    this.#pi.registerCommand(IDENTITY.command, {
      description: "Pi Metrics: summary, details, dashboard, footer, settings, update, uninstall",
      getArgumentCompletions: async (prefix) => (await hub()).complete(prefix),
      handler: async (args, ctx) => {
        if (this.#uninstalled) {
          if (ctx.hasUI)
            ctx.ui.notify(`${IDENTITY.product} was uninstalled. Restart Pi without -e to unload it.`, "info");
          return;
        }
        const subcommands = await hub();
        if (this.#ended) return;
        this.#ctx = ctx;
        await subcommands.run(args, ctx);
      },
    });
  }

  #followSession(): void {
    const on = this.#on;
    on("session_start", async (_event, ctx) => {
      this.#ended = false;
      this.#restore(ctx);
      this.#agents.start();
      this.#bus.ready();
      if (ctx.mode === "tui") await this.#showInterface(ctx);
      if (process.env.PI_SESSION_ID) await this.#reportToParent(ctx);
    });
    on("session_tree", (_event, ctx) => this.#restore(ctx));
    on("session_shutdown", (_event, ctx) => this.#shutdown(ctx));
    on("model_select", (_event, ctx) => {
      this.#engine.modelChanged(ctx);
      this.#engine.refreshContext(ctx);
      this.#repaint();
    });
    on("thinking_level_select", (_event, ctx) => {
      this.#engine.modelChanged(ctx);
      this.#repaint();
    });
    on("session_before_compact", (_event, ctx) => {
      this.#takeTurn(ctx);
      this.#engine.compactionStarted();
    });
    on("session_compact", (_event, ctx) => {
      this.#engine.compactionEnded(this.#saving(ctx));
      this.#engine.sync(ctx);
      this.#repaint();
    });
    on("session_compact_failed", (_event, ctx) => this.#engine.compactionEnded(this.#saving(ctx)));
    on("session_info_changed", (_event, ctx) => {
      this.#engine.refreshName(ctx);
      this.#repaint();
    });
  }

  async #showInterface(ctx: ExtensionContext): Promise<void> {
    const { TerminalInterface } = await terminalInterface();
    this.#terminal ??= new TerminalInterface({
      pi: this.#pi,
      engine: this.#engine,
      store: this.#store,
      lifecycle: this.#lifecycle,
      context: () => this.#ctx,
    });
    this.#terminal.start(ctx);
  }

  async #reportToParent(ctx: ExtensionContext): Promise<void> {
    const { ParentReporter } = await parentReporter();
    this.#parent ??= new ParentReporter(this.#engine, this.#agentDir);
    await this.#parent.start(ctx);
  }

  #followActivity(): void {
    const on = this.#on;
    on("before_agent_start", (event) => this.#engine.preparePrompt(event));
    on("agent_start", (_event, ctx) => {
      this.#recorder.agentStarted();
      // Before Pi shows its own indicator for the new run.
      this.#terminal?.thinking.requestStarted(ctx);
      this.#parent?.update(ctx);
      this.#repaint();
    });
    on("turn_start", (_event, ctx) => this.#takeTurn(ctx));
    on("context_with_system", (event, ctx) => {
      this.#recorder.requestStarted(event, ctx);
      this.#terminal?.thinking.requestStarted(ctx);
      this.#repaint();
    });
    on("after_provider_response", ({ status, headers }, ctx) => {
      this.#engine.providerAnswered(status, headers, ctx);
      this.#recorder.providerAnswered(status, ctx);
    });
    on("message_update", (event, ctx) => {
      this.#terminal?.thinking.replyUpdated(event.assistantMessageEvent, ctx);
      this.#recorder.replyUpdated(event);
      this.#observeContext(event);
    });
    on("provider_stream_event", (event, ctx) => this.#takeProviderEvent(event, ctx));
    on("message_end", ({ message }, ctx) => {
      if (message.role !== "assistant") return;
      this.#turns.replied();
      this.#terminal?.thinking.rest();
      this.#recorder.replyEnded(message, ctx);
      this.#repaint();
    });
    on("agent_end", (_event, ctx) => {
      this.#terminal?.thinking.stop();
      this.#takeTurn(ctx);
      this.#recorder.stopSampling();
      this.#repaint();
    });
    on("agent_settled", ({ aborted }, ctx) => {
      if (!isUsable(ctx)) {
        this.#recorder.reset();
        this.#terminal?.footer.release();
        return;
      }
      this.#recorder.agentSettled(aborted, ctx);
      void this.#engine.readChildSessions();
      this.#parent?.update(ctx);
      this.#agents.readRuns();
      this.#repaint();
    });
  }

  #followTools(): void {
    const on = this.#on;
    on("tool_execution_start", (event, ctx) => {
      this.#recorder.toolStarted(event);
      if (event.parentToolCallId) return;
      this.#agents.toolStarted();
      // Pi has stored the reply that called the tool, which the agents it starts belong to.
      this.#engine.sync(ctx);
      this.#parent?.updateWhenDue(ctx);
    });
    on("tool_execution_update", (event, ctx) => {
      this.#bus.takeDetails(event.partialResult, event.toolCallId, ctx);
      this.#engine.toolUpdated(event);
      this.#agents.watchSessions();
    });
    on("tool_execution_end", (event, ctx) => this.#toolEnded(event, ctx));
  }

  #toolEnded(event: ToolExecutionEndEvent, ctx: ExtensionContext): void {
    const { toolCallId, toolName, parentToolCallId, result, isError } = event;
    this.#bus.takeDetails(result, toolCallId, ctx);
    this.#recorder.toolEnded(event);
    if (parentToolCallId) {
      this.#engine.sync(ctx);
      this.#engine.nestedToolEnded(toolCallId, toolName, result, isError, this.#saving(ctx));
      this.#repaint();
      // A run the tool started has written its record by now.
    } else this.#agents.readRuns();
  }

  #saving(ctx: ExtensionContext): (type: string, data: unknown) => boolean {
    return (type, data) => this.#writer.save(type, data, ctx);
  }

  #restore(ctx: ExtensionContext): void {
    this.#terminal?.thinking.stop();
    this.#recorder.reset();
    this.#engine.restore(ctx);
    this.#repaint();
  }

  /** Handles the turn Pi stored since the last call. */
  #takeTurn(ctx: ExtensionContext): void {
    const turn = this.#turns.take(ctx);
    if (!turn) return;
    const engine = this.#engine;
    engine.sync(ctx);
    for (const { message } of turn.results) this.#bus.takeDetails(message, message.toolCallId, ctx);
    void engine.readChildSessions();
    this.#recorder.turnStored(turn, ctx);
  }

  /** Providers that count the prompt while they answer: what they say beats an estimate. */
  #observeContext({ message }: MessageUpdateEvent): void {
    if (!this.#recorder.streaming || message.role !== "assistant" || isPlaceholder(message)) return;
    if (this.#engine.observeContext(contextTokens(message.usage))) this.#repaint();
  }

  /** Antigravity tells of its own tools and of the context its server counts. */
  #takeProviderEvent({ data }: ProviderStreamEvent, ctx: ExtensionContext): void {
    // Not of requests that only keep the cache warm.
    if (!this.#recorder.streaming || !isRecord(data)) return;
    this.#terminal?.thinking.providerEvent(data, ctx);
    const { type, used, size } = data;
    if (type !== "usage_update" || typeof used !== "number") return;
    if (this.#engine.observeContext(used, typeof size === "number" ? size : undefined)) this.#repaint();
  }

  /** Ends every timer and the pane. */
  async #stopBackground(): Promise<void> {
    this.#agents.stop();
    this.#recorder.stopSampling();
    await this.#terminal?.stop();
  }

  /** After this, nothing of the package acts any more, also when no reload follows. */
  async #retire(): Promise<void> {
    this.#uninstalled = true;
    this.#bus.detach();
    const stopped = this.#stopBackground();
    if (this.#ctx) this.#terminal?.footer.setEnabled(this.#ctx, false);
    await stopped;
  }

  /** Pi waits for this, so that the pane is closed and the summary written before it ends. */
  async #shutdown(ctx: ExtensionContext): Promise<void> {
    this.#ended = true;
    this.#bus.detach();
    const stopped = this.#stopBackground();
    try {
      this.#recorder.shutdown(ctx, this.#turns.take(ctx));
      await this.#parent?.end(ctx);
      if (this.#printsSummary(ctx)) process.stderr.write((await summaries()).runSummary(this.#engine, ctx));
    } finally {
      this.#parent?.release();
      this.#terminal?.footer.release();
      await stopped;
    }
  }

  /** Stdout belongs to the answer of such a run. */
  #printsSummary({ mode }: ExtensionContext): boolean {
    if (mode !== "print" && mode !== "json") return false;
    return this.#store.get("summary.print") || this.#pi.getFlag("metrics-summary") === true;
  }
}

/** Observes only: what it keeps in the session are numbers that never reach the model. */
export default function metricsExtension(pi: ExtensionAPI): void {
  new MetricsExtension(pi).register();
}
