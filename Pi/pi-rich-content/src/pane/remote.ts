import { isAbsolute } from "node:path";
import { getCellDimensions } from "@earendil-works/pi-tui";
import type { ArtifactReport } from "../artifacts/report.ts";
import type { SessionScope } from "../host/scope.ts";
import { plainLine, plainText } from "../kit/text.ts";
import type { PageReply } from "../replies/page-quotes.ts";
import type { WaitingReply } from "../replies/reply.ts";
import { desktopAvailable } from "../terminal/terminal.ts";
import { pageScale } from "../viewer/cells.ts";
import type { ChatLink } from "../viewer/chat-link.ts";
import { fitsBeside, type Display, type DisplayState, type View } from "../viewer/display.ts";
import { isArtifact, type MediaItem, type PageItem } from "../viewer/media.ts";
import type { Stand } from "../viewer/saved-view.ts";
import { Connection } from "./connection.ts";
import { dialogOpen } from "./dock.ts";
import { placeFor, ChatZoomed, SplitUnavailable, type Driver } from "./place.ts";
import { NodeUnavailable } from "./process.ts";
import type { Position, Preferences, ToChat } from "./protocol.ts";
import { handoff, type resume } from "./reload.ts";

interface Host {
  readonly scope: SessionScope;
  readonly chat: ChatLink;
  readonly driver: Driver | "window" | "dock";
  readonly measure?: (() => void) | undefined;
  readonly keep?: ((shown: { item: MediaItem; stand: Stand } | undefined, hungUp?: boolean) => void) | undefined;
  readonly moved?: ((key: string, spot: unknown) => void) | undefined;
  readonly move?: (() => void) | undefined;
  /** A comment that is being written in a page, or none any more. */
  readonly writing?: ((page: string, draft: PageReply | undefined) => void) | undefined;
  /** The viewer is gone with all that was in its pages. */
  readonly gone?: (() => void) | undefined;
}

function preferences({ ctx, agentDir, settings, browser }: SessionScope): Preferences {
  const { theme } = ctx.ui;
  return {
    agentDir,
    cwd: ctx.cwd,
    browser: browser ?? "",
    online: settings.get("artifacts.libraries"),
    open: settings.get("artifacts.open"),
    keys: {
      viewer: settings.get("keys.viewer"),
      place: settings.get("keys.place"),
      select: settings.get("keys.select"),
      reply: settings.get("keys.reply"),
      aside: settings.get("keys.aside"),
    },
    bar: settings.get("replies.bar"),
    cell: getCellDimensions(),
    scale: pageScale(),
    appearance: theme.appearance,
    colors: {
      text: theme.getFgAnsi("text"),
      accent: theme.getFgAnsi("accent"),
      dim: theme.getFgAnsi("dim"),
      muted: theme.getFgAnsi("muted"),
      warning: theme.getFgAnsi("warning"),
      borderMuted: theme.getFgAnsi("borderMuted"),
      selectedBg: theme.getBgAnsi("selectedBg"),
      toolPendingBg: theme.getBgAnsi("toolPendingBg"),
    },
  };
}

/** A private window cannot ask permission to read outside the project. Only Pi has the SDK's image resizer. */
async function windowPicture(
  { href, key, title }: Extract<MediaItem, { kind: "link" }>,
  scope: SessionScope,
): Promise<MediaItem> {
  const { loadPicture } = await import("../pictures/visuals.ts");
  const picture = await loadPicture(href, {
    cwd: scope.ctx.cwd,
    signal: AbortSignal.any([scope.signal, AbortSignal.timeout(10_000)]),
    allow: async () => false,
  });
  if (!picture) throw new Error("The picture is outside the working directory.");
  return { kind: "picture", key, title, ...picture };
}

function item(start: MediaItem): MediaItem {
  if (start.kind === "picture" && start.path && !isAbsolute(start.path)) {
    const copy = { ...start };
    delete copy.path;
    return copy;
  }
  return start.kind === "page" ? { ...start, pictures: [] } : start;
}

/** One viewer process at a time. The session, not the connection, chooses another display on failure. */
export class RemoteDisplay implements Display {
  readonly #host: Host;
  #target: Connection | undefined;
  #driver: Host["driver"];
  #visible: MediaItem | undefined;
  #leaf: string | null | undefined;
  #view: View | undefined;
  #key: string | undefined;
  #position: Position | undefined;
  #marks: readonly WaitingReply[] = [];
  #reportOnly = false;
  #warming = false;
  #dismissed = false;
  #disposed = false;

  constructor(host: Host) {
    this.#host = host;
    this.#driver = host.driver;
  }

  attach(saved: NonNullable<ReturnType<typeof resume>>, view: View | undefined): void {
    if (saved.kind === "dismissed") {
      this.#dismissed = true;
      return;
    }
    // A fork can begin before the artifact. Its page must not send to a chat that has never heard of it.
    if (!view && saved.item && isArtifact(saved.item)) return void saved.connection.dispose();
    this.#key = saved.key;
    this.#view = view;
    this.#visible = saved.item ?? view?.start;
    saved.connection.resume(this.#host.scope);
    this.#bind(saved.connection);
    this.#keep();
    this.reconcile();
  }

  get key(): string | undefined {
    return this.#key;
  }

  get state(): DisplayState {
    if (this.#reportOnly || !this.#target?.live) return "closed";
    return this.#target.away ? "away" : "shown";
  }

  setVisible(shown: boolean, keyboard: boolean): Promise<void> {
    // An empty viewer has nothing to come back to.
    if (this.#target && !this.#warming && this.#driver !== "window") return this.#target.setVisible(shown, keyboard);
    this.#dismissed = true;
    this.#host.keep?.(undefined);
    return this.#stop();
  }

  async move(): Promise<void> {
    const driver = this.#destination();
    if (!driver) return;
    const target = this.#target;
    if (target && this.#driver !== "window") await target.move(driver, this.#host.scope.ctx.ui.getEditorText() === "");
    this.#driver = target?.driver ?? driver;
  }

  reseat(): void {
    const driver = this.#destination();
    if (!driver) return;
    this.#driver = driver;
    this.#target?.reseat(driver);
  }

  /** The place in the terminal that the settings and the window ask for now. */
  #destination(): Exclude<Host["driver"], "window"> | undefined {
    const place = placeFor(this.#host.scope);
    if (place.place === "window") return undefined;
    if (place.place === "dock") this.#host.measure?.();
    return place.place === "pane" ? place.driver : "dock";
  }

  async show(view: View, focus: boolean, stand?: Stand): Promise<void> {
    if (this.#driver === "window" && !desktopAvailable()) {
      this.#host.chat.notice(
        "No local desktop is available to open a browser window. Open the file on your local machine instead.",
      );
      return;
    }
    this.#dismissed = this.#warming = false;
    const refocus = focus && this.state === "shown";
    const { start } = view;
    const media =
      this.#driver === "window" && start.kind === "link" ? await windowPicture(start, this.#host.scope) : item(start);
    const full = start.kind !== "page" && start.kind !== "card" && !(start.kind === "picture" && start.attached);
    // With a place of its own it comes back by itself, which is no reason to end a zoom of the user's.
    const target = this.#open(false, focus, stand !== undefined, stand ?? { place: "dock", full });
    const { passage, spot, ...selected } = view;
    const position = this.#remember(selected);
    // A page must be shown before a concurrent report can claim this opening.
    const prepared = target.picture(media);
    const shown = prepared instanceof Promise ? await prepared : prepared;
    if (this.#target !== target || this.#view !== selected) return;
    target.send({ type: "show", item: shown, passage, spot, ...position });
    await this.#stands(target);
    if (this.#target === target && this.#view === selected) {
      this.#visible = view.start;
      this.#keep();
      if (refocus) await target.focus();
    }
  }

  async warm(generated: boolean): Promise<void> {
    if (this.#wait || this.#warming || this.state === "away") return;
    this.#warming = this.state === "closed";
    try {
      const target = this.#open(false, false, true);
      target.send({ type: "warm", generated });
      await this.#stands(target);
    } catch (error) {
      if (error instanceof NodeUnavailable || (error instanceof ChatZoomed && !this.#host.scope.surface.fullscreen))
        return;
      if (!this.#disposed && this.#warming) throw error;
    }
  }

  cancelWarm(): void {
    if (this.#warming) void this.#stop();
  }

  async present(
    view: View<PageItem>,
    picture: boolean,
    reportOnly = this.#wait && this.state === "closed",
  ): Promise<ArtifactReport> {
    this.#warming = false;
    let target: Connection | undefined;
    try {
      target = this.#open(reportOnly, false, true);
      const previous = this.#view;
      const answer = target.present(view.start, picture, this.#remember(view));
      answer.catch(() => undefined);
      await this.#stands(target);
      const report = await answer;
      if (report.place === "waiting" && previous && this.#view === view && this.#target === target)
        target.send({ type: "position", ...this.#remember(previous) });
      if (
        this.#target === target &&
        this.#view === view &&
        (report.place === "side" || report.place === "full" || report.place === "window")
      ) {
        this.#visible = view.start;
        this.#keep();
      }
      return report;
    } catch (error) {
      if (error instanceof ChatZoomed && !this.#host.scope.surface.fullscreen) return this.present(view, picture, true);
      if (error instanceof SplitUnavailable) throw error;
      // A click promoted a report-only check to a real display. Inspect the page the user can now see.
      if (reportOnly && this.state !== "closed" && !this.#disposed) return this.present(view, picture);
      const unavailable = error instanceof NodeUnavailable ? error.message : "the viewer closed or did not answer.";
      return { place: { unavailable }, kept: false, problems: [] };
    } finally {
      const unseen = this.#reportOnly || (this.#driver === "window" && !desktopAvailable());
      if (unseen && target && target === this.#target) await this.#stop();
    }
  }

  /** Nothing opens by itself where the user does not want it, nor over a chat in which somebody may be writing. */
  get #wait(): boolean {
    const { enabled, settings, surface } = this.#host.scope;
    const open = settings.get("artifacts.open");
    if (this.#dismissed || !enabled || !surface.showImages || open === "off") return true;
    if (this.#driver !== "dock") return false;
    return open === "full" ? dialogOpen(surface) : !fitsBeside(surface.screen?.terminal.columns);
  }

  leave(): void {
    this.#target?.leave();
  }

  notice(text: string): void {
    this.#target?.send({ type: "notice", text });
  }

  mark(quotes: readonly WaitingReply[]): void {
    this.#marks = quotes;
    this.#target?.send({ type: "marks", quotes });
  }

  #keep(hungUp = false): void {
    if (this.#disposed) return;
    const stand = this.#target?.stand ?? (this.#driver === "window" ? { place: "window" as const } : undefined);
    this.#host.keep?.(stand && this.#visible ? { item: this.#visible, stand } : undefined, hungUp);
  }

  reconcile(): void {
    this.#target?.reconcile();
    const view = this.#view;
    if (!view) return;
    const leaf = this.#host.scope.ctx.sessionManager.getLeafId();
    if (this.#leaf === leaf && this.#position?.count === view.count()) return;
    this.#leaf = leaf;
    const before = this.#position;
    const index = view.index(view.start.key);
    // An artifact can leave the gallery on /tree. A page opened on its own has its own list instead.
    if (index < 0 && isArtifact(view.start)) {
      this.#host.keep?.(undefined);
      void this.#stop();
      return;
    }
    const position = this.#remember(view, index);
    if (before?.count !== position.count || before.index !== position.index)
      this.#target?.send({ type: "position", ...position });
  }

  settingsChanged(): void {
    this.#target?.send({ type: "configure", preferences: preferences(this.#host.scope) });
  }

  async dispose(reload = false, waiting?: PageItem): Promise<void> {
    this.#disposed = true;
    const { scope } = this.#host;
    const driver = this.#driver;
    if (reload && this.#target?.live && this.#key && !this.#reportOnly) {
      handoff(scope, { kind: "live", connection: this.#target, driver, key: this.#key, item: this.#visible, waiting });
      this.#target = undefined;
      return;
    }
    if (reload && this.#dismissed) handoff(scope, { kind: "dismissed" });
    await this.#stop();
  }

  #open(reportOnly: boolean, focus: boolean, automatic = false, stand?: Stand): Connection {
    if (this.#disposed) throw new Error("The session has ended.");
    if (reportOnly !== this.#reportOnly) void this.#stop();
    if (this.#target?.live) return this.#target;
    this.#reportOnly = reportOnly;
    const { scope } = this.#host;
    if (!reportOnly && this.#driver === "dock") this.#host.measure?.();
    const target = Connection.open({
      driver: reportOnly ? "hidden" : this.#driver,
      scope,
      focus,
      automatic,
      stand: stand ?? { place: "dock", full: scope.settings.get("artifacts.open") === "full" },
    });
    this.#bind(target);
    return target;
  }

  /** Waits until it is there. One that was given up meanwhile is no failure, and for a refused split there is another place. */
  async #stands(target: Connection): Promise<void> {
    try {
      await target.opened;
    } catch (error) {
      if (this.#target !== target) return;
      if (
        error instanceof NodeUnavailable ||
        error instanceof SplitUnavailable ||
        this.#driver === "window" ||
        this.#reportOnly
      )
        throw error;
      throw new SplitUnavailable(this.#driver + " split unavailable", { cause: error });
    }
  }

  async #stop(): Promise<void> {
    const target = this.#target;
    this.#warming = false;
    this.#view = this.#target = this.#key = this.#visible = undefined;
    this.#host.gone?.();
    await Promise.allSettled([target?.opened, target?.dispose()]);
  }

  #bind(target: Connection): void {
    this.#target = target;
    this.settingsChanged();
    this.mark(this.#marks);
    // One that never came was not lost.
    void target.opened.then(() => this.#target === target && this.#listen(target)).catch(() => undefined);
  }

  #listen(target: Connection): void {
    target.listen({
      message: (message) => this.#message(message),
      changed: () => this.#keep(),
      lost: () => {
        if (this.#target !== target) return;
        this.#view = this.#target = this.#key = undefined;
        this.#warming = false;
        if (this.#reportOnly) return;
        this.#host.gone?.();
        this.#visible = undefined;
        this.#keep(target.hungUp);
        this.#dismissed = target.dismissed;
        if (!this.#dismissed)
          this.#host.scope.notify("The viewer stopped unexpectedly. Open an item to start it again.", "warning");
      },
    });
  }

  #remember(view: View, index = view.index(view.start.key)): Position {
    this.#view = view;
    this.#key = view.start.key;
    this.#position = index < 0 ? { index: 0, count: 1 } : { index, count: view.count() };
    return this.#position;
  }

  #message(message: ToChat): void {
    const { scope, chat } = this.#host;
    if (!scope.live || this.#disposed) return;
    switch (message.type) {
      case "select": {
        const view = this.#view;
        view?.select(message.index, (start) => {
          void this.show({ ...view, start }, false).catch((error) => chat.notice(plainLine(String(error))));
        });
        break;
      }
      case "focusChat":
      case "focusViewer":
        void this.#target
          ?.focus(message.type === "focusChat" ? "chat" : "viewer")
          .catch(() => this.notice("Could not move the keyboard. Click the pane you want to type in."));
        break;
      case "move":
        this.#host.move?.();
        break;
      case "toggle":
        chat.toggle();
        break;
      case "copy":
        chat.copy(message.text);
        break;
      case "send":
        chat.send(plainText(message.text), plainLine(message.title));
        break;
      case "spot":
        if (this.#visible?.kind === "page" && this.#visible.path === message.file)
          this.#host.moved?.(this.#visible.key, message.spot);
        break;
      case "quote": {
        chat.quote(message.quote, message.aside);
        break;
      }
      case "writing":
        this.#host.writing?.(message.page, message.quote);
        break;
      case "notice":
        chat.notice(plainLine(message.text));
        break;
      default:
        break;
    }
  }
}
