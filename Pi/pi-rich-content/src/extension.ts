import {
  getAgentDir,
  type ExtensionAPI,
  type ExtensionContext,
  type SessionShutdownEvent,
} from "@earendil-works/pi-coding-agent";
import type { KeyId } from "@earendil-works/pi-tui";
import { richCommands } from "./app/commands.ts";
import { registerDemoRenderers } from "./app/demo.ts";
import type { RichSession } from "./app/session.ts";
import { IDENTITY } from "./identity.ts";
import { CommandHub } from "./kit/command/hub.ts";
import { maintenanceCommands, PackageLifecycle } from "./kit/lifecycle/lifecycle.ts";
import { onPromptExpand } from "./kit/prompt.ts";
import { createSettings, type Settings } from "./settings.ts";

const MATH_GUIDELINE =
  "Write mathematics as LaTeX: $...$ for inline math and $$...$$ for display math. Do not replace formulas with Unicode symbols or plain-text notation.";

/** The plugin as Pi loads it: settings, commands, shortcuts and events. What draws loads with the first TUI session. */
class RichContent {
  readonly #pi: ExtensionAPI;
  readonly #agentDir = getAgentDir();
  readonly #settings: Settings = createSettings(this.#agentDir).load();
  readonly #lifecycle: PackageLifecycle;
  #session: RichSession | undefined;
  /** Counts the starts and ends of sessions: a session whose modules arrive after its end never begins. */
  #turn = 0;
  /** The tool list is part of the prompt a provider caches, so it never changes within a session. */
  #toolRegistered = false;

  constructor(pi: ExtensionAPI) {
    this.#pi = pi;
    this.#lifecycle = new PackageLifecycle(pi, this.#agentDir, IDENTITY);
  }

  install(): void {
    const pi = this.#pi;
    registerDemoRenderers(pi);
    pi.registerMarkdownTransformer((markdown, context) => this.#session?.transform(markdown, context) ?? markdown);
    pi.on("before_agent_start", ({ systemPromptOptions: { promptGuidelines } }) => {
      if (!this.#session?.scope.enabled || !this.#settings.get("prompt.latex")) return;
      if (!promptGuidelines.includes(MATH_GUIDELINE)) promptGuidelines.push(MATH_GUIDELINE);
    });
    pi.on("session_start", ({ reason, previousSessionFile }, ctx) =>
      this.#start(ctx, reason === "reload", reason === "fork" ? previousSessionFile : undefined),
    );
    pi.on("session_tree", () => this.#session?.branchChanged());
    pi.on("session_shutdown", ({ reason }) => this.#stop(reason));
    // Pi says nothing when its settings change: they are read again at these events and when the input field returns.
    pi.on("ui_prompt_start", () => this.#session?.refreshSettings());
    pi.on("agent_start", () => this.#session?.refreshSettings());
    pi.on("message_update", ({ assistantMessageEvent, message }) => {
      this.#session?.streaming(assistantMessageEvent);
      this.#session?.replies.hear(message);
    });
    pi.on("agent_end", () => this.#session?.cancelWarm());
    onPromptExpand(pi, (event, ctx, run) => this.#session?.attachments.input(event, ctx, run));
    pi.on("message_start", ({ message }) => this.#session?.messageStart(message));
    pi.on("message_end", ({ message }) => this.#session?.replies.hear(message, true));
    pi.on("tool_call", (event) => this.#session?.workingCopies.guard(event));
    // Pi puts the text of a message back into the editor, but not its attachments.
    pi.on("session_before_tree", ({ preparation }) => this.#session?.attachments.goingBack(preparation.targetId));
    pi.on("session_before_fork", ({ entryId }) => {
      const session = this.#session;
      if (!session) return;
      if (!session.replies.canFork(entryId)) return { cancel: true };
      session.attachments.goingBack(entryId);
    });
    this.#settings.subscribe((keys) => this.#session?.settingsChanged(keys));
    this.#registerShortcuts();
    this.#registerCommands();
  }

  async #start(ctx: ExtensionContext, reloaded: boolean, forkedFrom?: string): Promise<void> {
    if (ctx.mode !== "tui") return;
    const turn = ++this.#turn;
    const { artifactToolFor, RichSession } = await import("./app/session.ts");
    if (turn !== this.#turn) return;
    this.#lifecycle.log.start();
    if (turn > 1) this.#settings.load();
    const session = await RichSession.start(this.#pi, ctx, this.#settings, this.#agentDir, reloaded, forkedFrom);
    if (turn !== this.#turn) return session.dispose();
    this.#session = session;
    if (!this.#toolRegistered && session.scope.enabled && this.#settings.get("artifacts.enabled")) {
      this.#toolRegistered = true;
      this.#pi.registerTool(artifactToolFor(this.#settings, this.#agentDir, () => this.#session));
    }
    const { warnings } = this.#settings;
    if (warnings.length)
      session.scope.notifySoon([`${IDENTITY.product} ${IDENTITY.version}`, ...warnings].join("\n"), "warning");
    if (this.#settings.get("update.check")) void this.#lifecycle.announceUpdate(ctx);
  }

  async #stop(reason: SessionShutdownEvent["reason"] = "quit"): Promise<void> {
    this.#turn++;
    const session = this.#session;
    this.#session = undefined;
    const keepViewer = reason === "reload" || reason === "fork";
    try {
      if (reason !== "quit") {
        session?.replies.sessionEnds(keepViewer);
        session?.attachments.sessionEnds(reason === "reload");
      }
    } finally {
      await session?.dispose(keepViewer);
    }
  }

  /** Pi reads shortcuts once, when it loads the extension. */
  #registerShortcuts(): void {
    const register = (key: string, description: string, run: (session: RichSession) => unknown): void => {
      if (!key) return;
      // SAFETY: the setting accepts only modifiers with one key, which is what a KeyId is.
      this.#pi.registerShortcut(key as KeyId, {
        description,
        handler: async () => {
          if (this.#session) await run(this.#session);
        },
      });
    };
    const settings = this.#settings;
    register(
      settings.get("keys.approve"),
      `Approve exact local files for the current ${IDENTITY.product} draft preview`,
      (session) => session.renderer?.approveImages(),
    );
    register(
      settings.get("keys.viewer"),
      "Toggle the viewer: pictures, diagrams, documents and artifacts of the session",
      (session) => session.view((viewer) => viewer.toggle()),
    );
    register(settings.get("keys.place"), "Move the viewer between a separate pane and fullscreen Pi", (session) =>
      session.moveViewer(),
    );
    register(settings.get("keys.source"), "Switch the input field between rendered Markdown and its source", () =>
      settings.set("input.mode", settings.get("input.mode") === "rich" ? "source" : "rich"),
    );
    register(settings.get("keys.attachments"), "View the attachments of the draft or the latest message", (session) =>
      session.viewAttachments(),
    );
    register(settings.get("keys.select"), "Select whole blocks in the chat or viewer", (session) =>
      session.replies.select(),
    );
    register(
      settings.get("keys.reply"),
      "Reply to the selected text, or to a paragraph of the last answer",
      (session) => session.replies.reply(),
    );
    register(settings.get("keys.aside"), "Ask about the selected text in a side conversation", (session) =>
      session.replies.aside(),
    );
  }

  #registerCommands(): void {
    const stop = (): Promise<void> => this.#stop();
    new CommandHub(
      {
        identity: IDENTITY,
        about: "Rich rendering, attachments and the viewer: status, settings, view, copy …",
        bare: "status",
      },
      [
        ...richCommands({
          pi: this.#pi,
          settings: this.#settings,
          log: this.#lifecycle.log,
          session: () => this.#session,
        }),
        ...maintenanceCommands(this.#lifecycle, {
          stop,
          plan: async (ctx) => {
            const { uninstallPlan } = await import("./app/installation.ts");
            return { ...(await uninstallPlan(ctx, this.#lifecycle, this.#settings)), stop };
          },
        }),
      ],
    ).register(this.#pi);
  }
}

export default function richContent(pi: ExtensionAPI): void {
  new RichContent(pi).install();
}
