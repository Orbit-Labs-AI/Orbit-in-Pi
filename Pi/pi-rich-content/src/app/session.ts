import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionContext, MarkdownTransformContext } from "@earendil-works/pi-coding-agent";
import * as tui from "@earendil-works/pi-tui";
import { AnswerCommands } from "../answers/answer-commands.ts";
import type { ArtifactPage, ArtifactReport } from "../artifacts/report.ts";
import { artifactTool } from "../artifacts/tool.ts";
import { Attachments } from "../attachments/attachments.ts";
import { WorkingCopies } from "../attachments/working-copies.ts";
import { sweepAbandoned } from "../files/temporary.ts";
import { namedType } from "../files/types.ts";
import { Disposal } from "../host/disposal.ts";
import { hearLinkClicks } from "../host/link-clicks.ts";
import { SessionScope } from "../host/scope.ts";
import { command, ID_PREFIX, IDENTITY } from "../identity.ts";
import { formatKey } from "../kit/keys.ts";
import { errorMessage } from "../kit/text.ts";
import type { Settings } from "../settings.ts";
import { SetupCommand } from "../setup/command.ts";
import { hearPictureClicks } from "../viewer/picture-clicks.ts";
import type { SessionViewer } from "../viewer/session-viewer.ts";
import { Renderer } from "./renderer.ts";

const WIDGET = `${ID_PREFIX}.renderer`;
const ATTACHMENTS_WIDGET = `${ID_PREFIX}.attachments`;
const EMPTY: tui.Component = { render: () => [], invalidate: () => undefined };

/** What the plugin runs in one TUI session. Every part stands on its own: a renderer that cannot start leaves the others. */
export class RichSession {
  readonly scope: SessionScope;
  readonly attachments: Attachments;
  readonly workingCopies: WorkingCopies;
  readonly answers: AnswerCommands;
  readonly setup: SetupCommand;
  readonly renderer: Renderer | undefined;
  /** Why the renderer did not start. */
  readonly problem: string | undefined;
  readonly #undo = new Disposal();
  /** Loaded with the first thing that is opened. */
  #viewer: Promise<SessionViewer> | undefined;
  #opened: SessionViewer | undefined;

  private constructor(scope: SessionScope) {
    this.scope = scope;
    try {
      const renderer = new Renderer(scope, (visual) => this.view((viewer) => viewer.openVisual(visual)));
      this.renderer = renderer;
      this.#undo.add(() => renderer.dispose());
    } catch (error) {
      this.problem = errorMessage(error, `${IDENTITY.product} could not start.`);
      scope.notify(this.problem, "warning");
    }
    this.workingCopies = new WorkingCopies(scope.ctx, scope.agentDir);
    this.attachments = new Attachments(scope, {
      copies: this.workingCopies,
      open: (items, start) => this.view((viewer) => viewer.openItems(items, { start, by: "click" })),
    });
    this.#undo.add(() => this.attachments.dispose());
    this.answers = new AnswerCommands(scope);
    this.#undo.add(() => this.answers.dispose());
    this.setup = new SetupCommand(scope);
    this.#undo.add(() => this.setup.dispose());
  }

  /** Nothing of a session that fails to start stays behind. */
  static async start(
    pi: ExtensionAPI,
    ctx: ExtensionContext,
    settings: Settings,
    agentDir: string,
  ): Promise<RichSession> {
    const session = new RichSession(new SessionScope(pi, ctx, settings, agentDir));
    try {
      session.#hook();
      sweepAbandoned();
      return session;
    } catch (error) {
      await session.dispose();
      throw error;
    }
  }

  #hook(): void {
    const { ui } = this.scope.ctx;
    const clicks = [
      hearLinkClicks(
        (url, outside) => this.attachments.openLink(url, outside) || (!outside && this.#openDocument(url)),
      ),
      hearPictureClicks((data, mimeType) => this.#openPicture(data, mimeType)),
    ];
    for (const click of clicks) this.#undo.add(() => click?.undo());
    // Without a reload (a package loaded with -e), a widget left in place would draw and build the dock anew.
    this.#undo.add(() => {
      ui.setWidget(WIDGET, undefined);
      ui.setWidget(ATTACHMENTS_WIDGET, undefined);
    });
    ui.setWidget(WIDGET, (screen) => this.#attach(screen));
    ui.setWidget(ATTACHMENTS_WIDGET, () => this.attachments.widget);
    this.renderer?.refresh();
  }

  transform(markdown: string, context: MarkdownTransformContext): string {
    return this.renderer?.transform(markdown, context) ?? markdown;
  }

  settingsChanged(): void {
    if (!this.scope.enabled) this.renderer?.releaseVisuals();
    this.renderer?.refresh();
  }

  /** Reads Pi's own settings again, and draws anew if they changed what may be drawn. */
  async refreshSettings(): Promise<void> {
    const { ctx, surface } = this.scope;
    const changed = await surface.refresh(ctx);
    if (!changed || !this.scope.live) return;
    if (!surface.showImages) this.renderer?.releaseVisuals();
    this.renderer?.refresh();
  }

  messageStart(message: { role: string; content?: unknown }): void {
    this.attachments.messageStart(message);
    void this.#viewer?.then(
      (viewer) => viewer.messageStart(message),
      () => undefined,
    );
  }

  /** Runs something in the viewer, which loads with its first use. */
  view(use: (viewer: SessionViewer) => void | Promise<void>): void {
    void this.#loadViewer()
      .then((viewer) => (this.scope.live ? use(viewer) : undefined))
      .catch((error) => this.scope.notify(errorMessage(error, "The viewer could not open."), "warning"));
  }

  viewAttachments(): void {
    const items = this.attachments.items();
    if (items.length) this.view((viewer) => viewer.openItems(items, { by: "key" }));
    else this.scope.notify("No attachments in the draft or the latest message.");
  }

  async present(artifact: ArtifactPage, wants: { picture: boolean }): Promise<ArtifactReport> {
    return (await this.#loadViewer()).present(artifact, wants);
  }

  /** How the user opens an artifact, as the transcript and the model say it. */
  opening(picture: boolean): string {
    const { settings, surface } = this.scope;
    const key = settings.get("keys.viewer");
    const way = key ? formatKey(key) : command("view");
    return picture && surface.showImages && surface.fullscreen ? `${way} or a click on its picture` : way;
  }

  repaint(): void {
    this.attachments.resetPictures();
    this.renderer?.reset();
  }

  dispose(): Promise<void> {
    this.scope.end();
    return this.#undo.run();
  }

  #loadViewer(): Promise<SessionViewer> {
    this.#viewer ??= import("../viewer/session-viewer.ts").then(({ SessionViewer }) => {
      this.scope.signal.throwIfAborted();
      const viewer = new SessionViewer(this.scope, { measure: () => this.renderer?.measureCells() });
      this.#undo.add(() => viewer.dispose());
      this.#opened = viewer;
      return viewer;
    });
    return this.#viewer;
  }

  #attach(screen: tui.TUI): tui.Component {
    const widget = this.renderer?.attach(screen) ?? EMPTY;
    this.scope.surface.screen = screen;
    return {
      // Drawn in every mode of Pi, so it notices when a change of mode took the viewer's place away.
      render: (width) => {
        this.#opened?.reconcile();
        return widget.render(width);
      },
      invalidate: () => widget.invalidate(),
    };
  }

  /** A picture of the transcript: only where the viewer can show it, else the click selects text as before. */
  #openPicture(data: string, mimeType: string): boolean {
    if (!this.scope.enabled || !this.scope.surface.showImages) return false;
    this.view((viewer) => viewer.openPicture(data, mimeType));
    return true;
  }

  /** A document an answer links opens in the viewer as well; source files stay with the user's editor. */
  #openDocument(url: string): boolean {
    const { enabled, surface } = this.scope;
    if (!enabled || !surface.showsPages || !url.startsWith("file:")) return false;
    const path = fileURLToPath(url);
    const type = namedType(path);
    if (!type?.reader || type.reader === "text") return false;
    this.view((viewer) => viewer.openFile(path));
    return true;
  }
}

/** The model's tool shows files in whichever session runs when it is called. */
export function artifactToolFor(
  settings: Settings,
  agentDir: string,
  session: () => RichSession | undefined,
): ReturnType<typeof artifactTool> {
  return artifactTool({
    agentDir,
    pictures: () => settings.get("artifacts.picture"),
    online: () => settings.get("artifacts.libraries"),
    opening: (picture) => session()?.opening(picture) ?? command("view"),
    present: (artifact, wants) => {
      const running = session();
      if (!running) throw new Error("The session has ended.");
      return running.present(artifact, wants);
    },
  });
}
