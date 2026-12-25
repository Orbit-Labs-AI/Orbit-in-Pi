import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionContext, MarkdownTransformContext } from "@earendil-works/pi-coding-agent";
import * as tui from "@earendil-works/pi-tui";
import { AnswerCommands } from "../answers/answer-commands.ts";
import type { ArtifactPage, ArtifactReport } from "../artifacts/report.ts";
import { artifactStream, artifactTool } from "../artifacts/tool.ts";
import { Attachments } from "../attachments/attachments.ts";
import { WorkingCopies } from "../attachments/working-copies.ts";
import { sweepAbandoned } from "../files/temporary.ts";
import { namedType } from "../files/types.ts";
import { Disposal } from "../host/disposal.ts";
import { hearLinkClicks } from "../host/link-clicks.ts";
import { SessionScope } from "../host/scope.ts";
import { command, ID_PREFIX, IDENTITY } from "../identity.ts";
import { errorMessage } from "../kit/text.ts";
import { placeFor, SplitUnavailable, type Place } from "../pane/place.ts";
import { resume } from "../pane/reload.ts";
import type { Quote, WaitingQuote } from "../replies/quote.ts";
import { Replies } from "../replies/replies.ts";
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
  readonly replies: Replies;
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
  viewerPlace: Place | undefined;
  #reload = false;
  /** The passages at the prompt, for a viewer that opens later. */
  #waiting: readonly WaitingQuote[] = [];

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
      show: (quote) => this.replies.show(quote),
      free: () => this.replies.collect(),
      note: () => this.replies.asides.note,
      waiting: (quotes) => {
        this.#waiting = quotes;
        this.#opened?.mark(quotes);
      },
    });
    this.#undo.add(() => this.attachments.dispose());
    this.replies = new Replies(scope, {
      reply: (quote) => this.attachments.reply(quote),
      focus: () => this.#opened?.leave(),
      open: (path, passage) => this.view((viewer) => viewer.openFile(path, passage)),
      repaint: () => this.repaint(),
    });
    this.#undo.add(() => this.replies.dispose());
    this.answers = new AnswerCommands(scope);
    this.#undo.add(() => this.answers.dispose());
    this.setup = new SetupCommand(scope);
    this.#undo.add(() => this.setup.dispose());
    this.#undo.add(() => this.#opened?.dispose(this.#reload));
  }

  /** Nothing of a session that fails to start stays behind. */
  static async start(
    pi: ExtensionAPI,
    ctx: ExtensionContext,
    settings: Settings,
    agentDir: string,
    reloaded: boolean,
  ): Promise<RichSession> {
    const session = new RichSession(new SessionScope(pi, ctx, settings, agentDir));
    try {
      session.#hook();
      session.replies.begin(reloaded);
      const saved = resume(session.scope);
      if (saved) await session.#loadViewer(saved);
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

  settingsChanged(keys: readonly string[]): void {
    if (!this.scope.enabled) this.renderer?.releaseVisuals();
    // The input field reads its settings each time it is drawn; the transcript has nothing to do with them.
    if (keys.every((key) => key.startsWith("input."))) this.scope.requestRender();
    else this.renderer?.refresh();
    this.#viewerSettings();
  }

  #viewerSettings(): void {
    if (!this.#opened) return;
    if (!this.scope.enabled || this.viewerPlace?.place !== placeFor(this.scope).place) this.#discardViewer();
    else this.#opened.settingsChanged();
  }

  #discardViewer(): void {
    const old = this.#opened;
    this.#opened = this.#viewer = this.viewerPlace = undefined;
    void old
      ?.dispose()
      .catch((error) => this.scope.notify(errorMessage(error, "Could not close the viewer."), "warning"));
  }

  /** Reads Pi's own settings again, and draws anew if they changed what may be drawn. */
  async refreshSettings(): Promise<void> {
    const { ctx, surface } = this.scope;
    const changed = await surface.refresh(ctx);
    if (!changed || !this.scope.live) return;
    if (!surface.showImages) this.renderer?.releaseVisuals();
    this.#viewerSettings();
    this.renderer?.refresh();
  }

  readonly streaming = artifactStream((generated) => {
    if (this.scope.enabled && this.scope.settings.get("artifacts.open") !== "off")
      this.view((viewer) => viewer.warm(generated));
  });

  cancelWarm(): void {
    void this.#viewer?.then(
      (viewer) => viewer.cancelWarm(),
      () => undefined,
    );
  }

  messageStart(message: { role: string; content?: unknown }): void {
    this.attachments.messageStart(message);
    this.replies.hear(message);
    void this.#viewer?.then(
      (viewer) => viewer.messageStart(message),
      () => undefined,
    );
  }

  /** Runs something in the viewer, which loads with its first use. */
  view(use: (viewer: SessionViewer) => void | Promise<void>): void {
    void this.#withViewer(use).catch((error) =>
      this.scope.notify(errorMessage(error, "The viewer could not open."), "warning"),
    );
  }

  async #withViewer<T>(use: (viewer: SessionViewer) => T | Promise<T>): Promise<T> {
    if (this.#opened?.state === "closed" && this.viewerPlace?.place !== placeFor(this.scope).place)
      this.#discardViewer();
    const viewer = await this.#loadViewer();
    this.scope.signal.throwIfAborted();
    try {
      return await use(viewer);
    } catch (error) {
      if (!(error instanceof SplitUnavailable) || !this.scope.live) throw error;
      // A warm-up and the tool itself can be waiting for the same refused split.
      if (this.#opened === viewer) {
        this.#discardViewer();
        const place = placeFor(this.scope, error.message);
        this.scope.notify("Viewer: " + place.reason + ". Using " + place.place + ".", "warning");
        return use(await this.#loadViewer(undefined, place));
      }
      if (!this.#viewer) throw error;
      return use(await this.#viewer);
    }
  }

  viewAttachments(): void {
    const items = this.attachments.items();
    if (items.length) this.view((viewer) => viewer.openItems(items, { by: "key" }));
    else this.scope.notify("No attachments in this session or the draft.");
  }

  async present(artifact: ArtifactPage, wants: { picture: boolean }): Promise<ArtifactReport> {
    return this.#withViewer((viewer) => viewer.present(artifact, wants));
  }

  /** How the user opens an artifact that waits, as the model is told. */
  opening(picture: boolean): string {
    const way = this.scope.shortcut("keys.viewer") || command("view");
    return picture && this.#drawsPictures ? `${way} or a click on its picture` : way;
  }

  /** How the user gets back to an artifact, as the transcript says it: the viewer may be open beside it. */
  returning(picture: boolean): string {
    const key = this.scope.shortcut("keys.viewer");
    const viewer = key ? `${key} toggles the viewer` : `${command("view")} opens the viewer`;
    return picture && this.#drawsPictures ? `Click its picture to open it · ${viewer}` : viewer;
  }

  /** Whether the transcript has pictures one can click. */
  get #drawsPictures(): boolean {
    const { fullscreen, protocol, showImages } = this.scope.surface;
    return showImages && fullscreen && Boolean(protocol);
  }

  repaint(): void {
    this.attachments.resetPictures();
    this.renderer?.reset();
  }

  dispose(reload = false): Promise<void> {
    this.#reload = reload;
    this.scope.end();
    return this.#undo.run();
  }

  /** A passage the user picked in the viewer, where they get to hear what became of it. */
  #quoted(quote: Quote, aside: boolean): string {
    if (aside) {
      void this.replies.asides.open(quote);
      return "Opening a side conversation…";
    }
    try {
      return this.replies.deliver(quote) ? "At your prompt" : "Waiting—finish or clear the command at your prompt";
    } catch (error) {
      return errorMessage(error);
    }
  }

  #loadViewer(saved?: ReturnType<typeof resume>, selected?: Place): Promise<SessionViewer> {
    this.#viewer ??= import("../pane/session.ts").then(async ({ viewerFor }) => {
      this.viewerPlace = selected ?? placeFor(this.scope);
      const viewer = await viewerFor(
        this.scope,
        {
          place: this.viewerPlace,
          measure: () => this.renderer?.measureCells(),
          draft: () => this.attachments.draftItems(),
          quote: (quote, aside) => this.#quoted(quote, aside),
        },
        saved,
      );
      if (!this.scope.live) {
        await viewer.dispose();
        this.scope.signal.throwIfAborted();
      }
      this.#opened = viewer;
      viewer.mark(this.#waiting);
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
      invalidate: () => {
        this.#opened?.settingsChanged();
        widget.invalidate();
      },
    };
  }

  /** A picture of the transcript: only where the viewer can show it, else the click selects text as before. */
  #openPicture(data: string, mimeType: string): boolean {
    if (!this.scope.enabled) return false;
    this.view((viewer) => viewer.openPicture(data, mimeType));
    return true;
  }

  /** A document an answer links opens in the viewer as well; source files stay with the user's editor. */
  #openDocument(url: string): boolean {
    if (!this.scope.enabled || !url.startsWith("file:")) return false;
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
    returning: (picture) => session()?.returning(picture) ?? "",
    present: (artifact, wants) => {
      const running = session();
      if (!running) throw new Error("The session has ended.");
      return running.present(artifact, wants);
    },
  });
}
