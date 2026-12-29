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
import { Tray } from "../kit/tray/tray.ts";
import { placeFor, SplitUnavailable, type Place } from "../pane/place.ts";
import { resume } from "../pane/reload.ts";
import type { PageReply } from "../replies/page-quotes.ts";
import { Replies } from "../replies/replies.ts";
import type { Settings } from "../settings.ts";
import { SetupCommand } from "../setup/command.ts";
import { artifactItem, latestArtifact, type PageItem } from "../viewer/media.ts";
import { hearPictureClicks } from "../viewer/picture-clicks.ts";
import { SavedView } from "../viewer/saved-view.ts";
import type { SessionViewer } from "../viewer/session-viewer.ts";
import { Renderer } from "./renderer.ts";
import { Reopening } from "./reopening.ts";

const WIDGET = `${ID_PREFIX}.renderer`;
const ATTACHMENTS_WIDGET = `${ID_PREFIX}.attachments`;
const EMPTY: tui.Component = { render: () => [], invalidate: () => undefined };
/**
 * The settings that the answers in the chat follow. The input field and the viewer read theirs each time they are drawn,
 * and a shortcut applies after /reload, which draws the chat anew.
 */
const DRAWS_CHAT = /^(?:general\.enabled$|render\.)/;
const SHOWS_CHIPS = /^(?:general\.enabled|attachments\.transcript)$/;

/** What the plugin runs in one TUI session. Every part stands on its own: a renderer that cannot start leaves the others. */
export class RichSession {
  readonly scope: SessionScope;
  readonly attachments: Attachments;
  readonly replies: Replies;
  readonly workingCopies: WorkingCopies;
  readonly answers: AnswerCommands;
  readonly setup: SetupCommand;
  readonly saved: SavedView;
  readonly renderer: Renderer | undefined;
  /** Why the renderer did not start. */
  readonly problem: string | undefined;
  readonly #undo = new Disposal();
  readonly #tray: Tray;
  #artifact: PageItem | undefined;
  #active: boolean | undefined;
  /** Loaded with the first thing that is opened. */
  #viewer: Promise<SessionViewer> | undefined;
  #opened: SessionViewer | undefined;
  #reopening: Reopening | undefined;
  viewerPlace: Place | undefined;
  #refused: string | undefined;
  #reload = false;

  private constructor(scope: SessionScope) {
    this.scope = scope;
    this.#tray = new Tray(IDENTITY.packageName, scope.ctx);
    this.#undo.add(() => this.#tray.dispose());
    try {
      const renderer = new Renderer(scope, {
        openVisual: (visual) => this.view((viewer) => viewer.openVisual(visual)),
        returned: () => this.refreshSettings(),
      });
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
    });
    this.#undo.add(this.attachments.waiting.onChange((replies) => this.#opened?.mark(replies)));
    this.#undo.add(() => this.attachments.dispose());
    this.replies = new Replies(scope, {
      waiting: this.attachments.waiting,
      focus: () => this.#opened?.leave(),
      open: (path, passage) => this.view((viewer) => viewer.openFile(path, passage)),
      repaint: () => this.repaint(),
    });
    this.#undo.add(() => this.replies.dispose());
    this.answers = new AnswerCommands(scope);
    this.#undo.add(() => this.answers.dispose());
    this.setup = new SetupCommand(scope);
    this.#undo.add(() => this.setup.dispose());
    this.saved = new SavedView(scope);
    this.#undo.add(async () => {
      if (!this.#reload) await this.saved.beforeClose();
      await this.#opened?.dispose(this.#reload);
      this.saved.end();
    });
  }

  /** Nothing of a session that fails to start stays behind. */
  static async start(
    pi: ExtensionAPI,
    ctx: ExtensionContext,
    settings: Settings,
    agentDir: string,
    reloaded: boolean,
    forkedFrom?: string,
  ): Promise<RichSession> {
    const session = new RichSession(new SessionScope(pi, ctx, settings, agentDir));
    try {
      session.#hook();
      session.replies.begin(reloaded);
      const saved = resume(session.scope, forkedFrom);
      if (saved) {
        if (saved.kind === "live") await session.saved.left();
        await session.#loadViewer(saved);
      } else session.#reopening = session.#reopened();
      session.#restoreArtifact();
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
    if (keys.some((key) => SHOWS_CHIPS.test(key))) this.attachments.redrawSent();
    if (keys.some((key) => DRAWS_CHAT.test(key))) this.renderer?.refresh();
    else this.scope.requestRender();
    this.#viewerSettings(keys.includes("viewer.place"));
    this.#syncArtifact();
  }

  moveViewer(): void {
    const { settings } = this.scope;
    const open = this.#opened && this.#opened.state !== "closed";
    const current = open ? this.viewerPlace?.place : settings.get("viewer.place");
    const wanted = current === "dock" ? "pane" : "dock";
    if (open && current === "window")
      return this.scope.notify("Close the browser window before switching to a terminal viewer.");
    if (open && placeFor(this.scope, undefined, wanted).place !== wanted) {
      return this.scope.notify(
        wanted === "dock"
          ? "The dock needs fullscreen Pi with Kitty picture cells, outside tmux."
          : "No graphics-capable pane is available here.",
      );
    }
    try {
      settings.set("viewer.place", wanted);
      if (!open)
        this.scope.notify(
          `The next viewer will prefer ${wanted === "dock" ? "the dock in fullscreen Pi" : "a separate pane"}.`,
        );
    } catch (error) {
      this.scope.notify(errorMessage(error, "Could not change the viewer setting."), "warning");
    }
  }

  #viewerSettings(move = false): void {
    const viewer = this.#opened;
    if (!viewer) return;
    if (move) this.#refused = undefined;
    const next = placeFor(this.scope, this.#refused);
    const previous = this.viewerPlace;
    if (
      !this.scope.enabled ||
      (previous?.place !== next.place && (previous?.place === "window" || next.place === "window"))
    ) {
      this.#discardViewer();
      return;
    }
    if (move || (previous?.place === "dock" && next.place === "pane" && !this.scope.surface.fullscreen)) {
      this.viewerPlace = next;
      void viewer.move()?.catch((error) => {
        if (this.#opened !== viewer || this.viewerPlace !== next) return;
        this.viewerPlace = previous;
        this.#refused = errorMessage(error, "Could not move the viewer.");
        this.scope.notify(this.#refused, "warning");
      });
    }
    viewer.settingsChanged();
  }

  #discardViewer(): void {
    const old = this.#opened;
    this.#refused = undefined;
    this.#opened = this.#viewer = this.viewerPlace = undefined;
    void old
      ?.dispose()
      .catch((error) => this.scope.notify(errorMessage(error, "Could not close the viewer."), "warning"));
  }

  /** Reads Pi's own settings again, and draws anew if they changed what may be drawn. */
  refreshSettings(): void {
    const { surface } = this.scope;
    if (!this.scope.live || !surface.refresh()) return;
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
    void this.#withViewer(use).then(
      () => this.#syncArtifact(),
      (error) => this.scope.notify(errorMessage(error, "The viewer could not open."), "warning"),
    );
  }

  async #withViewer<T>(use: (viewer: SessionViewer) => T | Promise<T>): Promise<T> {
    const { state } = this.#opened ?? {};
    const place = this.viewerPlace?.place;
    // What was in the dock when Pi left fullscreen mode has nowhere to come back to.
    const lost = state === "away" && place === "dock" && !this.scope.surface.fullscreen;
    if (lost || (state === "closed" && place !== placeFor(this.scope).place)) this.#discardViewer();
    else if (state === "away") {
      // Hidden on the Mac, it may come back on a phone, where half of the window is too little for a page.
      const next = placeFor(this.scope, this.#refused);
      if (next.place !== place && next.place !== "window") {
        this.viewerPlace = next;
        this.#opened?.reseat();
      }
    }
    // Move and toggle can arrive in one terminal read. An open viewer must hear both in order.
    const viewer = this.#opened ?? (await this.#loadViewer());
    this.scope.signal.throwIfAborted();
    try {
      return await use(viewer);
    } catch (error) {
      if (!(error instanceof SplitUnavailable) || !this.scope.live) throw error;
      // A warm-up and the tool itself can be waiting for the same refused split.
      if (this.#opened === viewer) {
        this.#discardViewer();
        this.#refused = error.message;
        const place = placeFor(this.scope, this.#refused);
        this.scope.notify("Viewer: " + place.reason + ". Using " + place.place + ".", "warning");
        return use(await this.#loadViewer(undefined, place));
      }
      if (!this.#viewer) throw error;
      return use(await this.#viewer);
    }
  }

  #reopened(): Reopening {
    return new Reopening({
      scope: this.scope,
      saved: this.saved,
      busy: () => this.#viewer !== undefined,
      open: async (left, place) => {
        if (this.#opened) this.#discardViewer();
        return (await this.#loadViewer(undefined, place)).reopen(left);
      },
    });
  }

  viewAttachments(): void {
    const items = this.attachments.items();
    if (items.length) this.view((viewer) => viewer.openItems(items, { by: "key" }));
    else this.scope.notify("No attachments in this session or the draft.");
  }

  async present(artifact: ArtifactPage, wants: { picture: boolean }, signal?: AbortSignal): Promise<ArtifactReport> {
    const report = await this.#withViewer((viewer) => viewer.present(artifact, wants, signal));
    this.#artifact = artifactItem(artifact);
    this.#syncArtifact(true);
    return report;
  }

  branchChanged(): void {
    this.#opened?.branchChanged();
    this.#restoreArtifact();
  }

  #restoreArtifact(): void {
    this.#artifact = latestArtifact(this.scope.ctx.sessionManager.getBranch());
    this.#syncArtifact(true);
  }

  #syncArtifact(changed = false): void {
    const page = this.scope.enabled && this.#artifact;
    const active = page ? (this.#opened?.showing(page.key) ?? false) : undefined;
    if (!changed && this.#active === active) return;
    this.#active = active;
    const open = () => {
      if (page) this.view((viewer) => viewer.openArtifact(page.key));
    };
    this.#tray.show({
      rank: 0,
      items: page ? [{ key: page.key, label: page.title, glyph: "▣", tone: "accent", active: !!active, open }] : [],
      list: open,
    });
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

  /** What the user said about a passage in the viewer, where they get to hear what became of it. */
  #quoted(reply: PageReply, aside: boolean): string {
    const { id, remove } = reply;
    if (aside) {
      void this.replies.askAside(reply);
      return "Opening a side conversation…";
    }
    if (remove && id !== undefined)
      return this.attachments.waiting.remove(id, reply.passages)
        ? `Reply #${id} removed from your prompt`
        : "This reply is no longer at your prompt";
    return this.replies.fromPage(reply);
  }

  #loadViewer(saved?: ReturnType<typeof resume>, selected?: Place): Promise<SessionViewer> {
    this.#viewer ??= import("../pane/session.ts").then(async ({ viewerFor }) => {
      const preferred =
        saved?.kind === "live"
          ? saved.driver === "dock" || saved.driver === "window"
            ? saved.driver
            : "pane"
          : undefined;
      this.viewerPlace = selected ?? placeFor(this.scope, undefined, preferred);
      const viewer = await viewerFor(
        this.scope,
        {
          place: this.viewerPlace,
          move: () => this.moveViewer(),
          measure: () => this.renderer?.measureCells(),
          keep: (shown, unasked) => this.saved.keep(shown, unasked),
          moved: (key, spot) => this.saved.moved(key, spot),
          draft: () => this.attachments.draftItems(),
          quote: (quote, aside) => this.#quoted(quote, aside),
          writing: (page, draft) => this.replies.writing(page, draft),
          gone: () => this.replies.viewerGone(),
        },
        saved,
      );
      if (!this.scope.live) {
        await viewer.dispose();
        this.scope.signal.throwIfAborted();
      }
      this.#opened = viewer;
      viewer.mark(this.attachments.waiting.list());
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
        this.#reopening?.drawn();
        if (this.#artifact) this.#syncArtifact();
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
    present: (artifact, wants, signal) => {
      const running = session();
      if (!running) throw new Error("The session has ended.");
      return running.present(artifact, wants, signal);
    },
  });
}
