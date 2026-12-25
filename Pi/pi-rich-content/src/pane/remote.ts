import { isAbsolute } from "node:path";
import { getCellDimensions } from "@earendil-works/pi-tui";
import type { ArtifactReport } from "../artifacts/report.ts";
import type { SessionScope } from "../host/scope.ts";
import { plainLine, plainText } from "../kit/text.ts";
import { quoteFrom, type WaitingQuote } from "../replies/quote.ts";
import { desktopAvailable } from "../terminal/terminal.ts";
import { pageScale } from "../viewer/cells.ts";
import type { ChatLink } from "../viewer/chat-link.ts";
import type { Display, DisplayState, View } from "../viewer/display.ts";
import type { MediaItem, PageItem } from "../viewer/media.ts";
import { Connection } from "./connection.ts";
import { canHide, SplitUnavailable, type Driver } from "./place.ts";
import type { Position, Preferences, ToChat } from "./protocol.ts";
import { handoff, type resume } from "./reload.ts";

interface Host {
  readonly scope: SessionScope;
  readonly chat: ChatLink;
  readonly driver: Driver | "window";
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
  #view: View | undefined;
  #key: string | undefined;
  #position: Position | undefined;
  #marks: readonly WaitingQuote[] = [];
  #reportOnly = false;
  #warming = false;
  #dismissed = false;
  #disposed = false;

  constructor(host: Host) {
    this.#host = host;
  }

  attach(saved: NonNullable<ReturnType<typeof resume>>, view: View | undefined): void {
    if (saved.kind === "dismissed") {
      this.#dismissed = true;
      return;
    }
    this.#key = saved.key;
    this.#view = view;
    this.#bind(saved.connection);
    this.reconcile();
  }

  get state(): DisplayState {
    if (this.#reportOnly || !this.#target?.live) return "closed";
    return this.#target.away ? "away" : "shown";
  }

  setVisible(shown: boolean, keyboard: boolean): Promise<void> {
    // An empty viewer has nothing to come back to.
    if (this.#target && !this.#warming && canHide(this.#host.driver)) return this.#target.setVisible(shown, keyboard);
    this.#dismissed = true;
    return this.#stop();
  }

  async show(view: View, focus: boolean): Promise<void> {
    if (this.#host.driver === "window" && !desktopAvailable()) {
      this.#host.chat.notice(
        "No local desktop is available to open a browser window. Open the file on your local machine instead.",
      );
      return;
    }
    this.#dismissed = this.#warming = false;
    const refocus = focus && this.state === "shown";
    const target = this.#open(false, focus);
    const { passage } = view;
    const selected = { ...view, passage: undefined };
    const position = this.#remember(selected);
    // A page must be shown before a concurrent report can claim this opening.
    const prepared = target.picture(item(view.start));
    const shown = prepared instanceof Promise ? await prepared : prepared;
    if (this.#target !== target || this.#view !== selected) return;
    target.send({ type: "show", item: shown, passage, ...position });
    await this.#stands(target);
    if (refocus && this.#target === target) await target.focus();
  }

  async warm(generated: boolean): Promise<void> {
    if (this.#wait || this.#warming || this.state === "away") return;
    this.#warming = this.state === "closed";
    try {
      const target = this.#open(false, false);
      target.send({ type: "warm", generated });
      await this.#stands(target);
    } catch (error) {
      if (!this.#disposed && this.#warming) throw error;
    }
  }

  cancelWarm(): void {
    if (this.#warming) void this.#stop();
  }

  async present(view: View<PageItem>, picture: boolean): Promise<ArtifactReport> {
    this.#warming = false;
    const reportOnly = this.#wait && this.state === "closed";
    let target: Connection | undefined;
    try {
      target = this.#open(reportOnly, false);
      const previous = this.#view;
      const answer = target.present(view.start, picture, this.#remember(view));
      answer.catch(() => undefined);
      await this.#stands(target);
      const report = await answer;
      if (report.place === "waiting" && previous && this.#view === view && this.#target === target)
        target.send({ type: "position", ...this.#remember(previous) });
      return report;
    } catch (error) {
      if (error instanceof SplitUnavailable) throw error;
      // A click promoted a report-only check to a real display. Inspect the page the user can now see.
      if (reportOnly && this.state !== "closed" && !this.#disposed) return this.present(view, picture);
      return { place: { unavailable: "the viewer closed or did not answer." }, kept: false, problems: [] };
    } finally {
      const unseen = this.#reportOnly || (this.#host.driver === "window" && !desktopAvailable());
      if (unseen && target && target === this.#target) await this.#stop();
    }
  }

  get #wait(): boolean {
    const { scope } = this.#host;
    return (
      this.#dismissed || !scope.enabled || !scope.surface.showImages || scope.settings.get("artifacts.open") === "off"
    );
  }

  notice(text: string): void {
    this.#target?.send({ type: "notice", text });
  }

  mark(quotes: readonly WaitingQuote[]): void {
    this.#marks = quotes;
    this.#target?.send({ type: "marks", quotes });
  }

  reconcile(): void {
    const view = this.#view;
    if (view && this.#position?.count !== view.count())
      this.#target?.send({ type: "position", ...this.#remember(view) });
  }

  settingsChanged(): void {
    this.#target?.send({ type: "configure", preferences: preferences(this.#host.scope) });
  }

  async dispose(reload = false, waiting?: PageItem): Promise<void> {
    this.#disposed = true;
    const { scope, driver } = this.#host;
    if (reload && this.#target?.live && this.#key && !this.#reportOnly) {
      handoff(scope, { kind: "live", connection: this.#target, driver, key: this.#key, waiting });
      this.#target = undefined;
      return;
    }
    if (reload && this.#dismissed) handoff(scope, { kind: "dismissed" });
    await this.#stop();
  }

  #open(reportOnly: boolean, focus: boolean): Connection {
    if (this.#disposed) throw new Error("The session has ended.");
    if (reportOnly !== this.#reportOnly) void this.#stop();
    if (this.#target?.live) return this.#target;
    this.#reportOnly = reportOnly;
    const target = Connection.open({ driver: reportOnly ? "hidden" : this.#host.driver, focus });
    this.#bind(target);
    return target;
  }

  /** Waits until it is there. One that was given up meanwhile is no failure, and for a refused split there is another place. */
  async #stands(target: Connection): Promise<void> {
    try {
      await target.opened;
    } catch (error) {
      if (this.#target !== target) return;
      if (this.#host.driver === "window" || this.#reportOnly) throw error;
      throw new SplitUnavailable(this.#host.driver + " split unavailable", { cause: error });
    }
  }

  async #stop(): Promise<void> {
    const target = this.#target;
    this.#warming = false;
    this.#view = this.#target = this.#key = undefined;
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
      lost: () => {
        if (this.#target !== target) return;
        this.#view = this.#target = this.#key = undefined;
        this.#warming = false;
        if (this.#reportOnly) return;
        this.#dismissed = target.dismissed;
        if (!this.#dismissed)
          this.#host.scope.notify("The viewer stopped unexpectedly. Open an item to start it again.", "warning");
      },
    });
  }

  #remember(view: View): Position {
    this.#view = view;
    this.#key = view.start.key;
    const index = view.index(view.start.key);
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
        void this.#target
          ?.focus("chat")
          .catch(() => this.notice("Could not return focus to Pi. Click the chat pane or switch panes."));
        break;
      case "toggle":
        chat.toggle();
        break;
      case "send":
        chat.send(plainText(message.text), plainLine(message.title));
        break;
      case "quote": {
        const quote = quoteFrom(message.quote);
        if (quote) chat.quote(quote, message.aside);
        break;
      }
      case "notice":
        chat.notice(plainLine(message.text));
        break;
      default:
        break;
    }
  }
}
