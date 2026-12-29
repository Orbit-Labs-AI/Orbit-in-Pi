import { access } from "node:fs/promises";
import { basename } from "node:path";
import { inspectPage } from "../artifacts/inspect.ts";
import type { ArtifactReport } from "../artifacts/report.ts";
import type { FilePage } from "../browser/page.ts";
import { displayPath } from "../files/names.ts";
import { TemporaryFiles } from "../files/temporary.ts";
import { fileType } from "../files/types.ts";
import { command } from "../identity.ts";
import { formatKey } from "../kit/keys.ts";
import { PageQuotes } from "../replies/page-quotes.ts";
import { pictureRegion } from "../replies/picture-region.ts";
import type { WaitingReply } from "../replies/reply.ts";
import { Browsers } from "./browsers.ts";
import { cellPixels, pageScale } from "./cells.ts";
import type { ChatLink } from "./chat-link.ts";
import type { Display, DisplayState, View, ViewHost, Placement, Layout } from "./display.ts";
import type { MediaItem, PageItem } from "./media.ts";
import { PageStage } from "./stage-page.ts";
import type { StageButton } from "./stage.ts";
import { Stages } from "./stages.ts";
import { Viewer } from "./viewer.ts";

/** A viewer on an existing terminal, shared by Pi's dock and the separate pane. */
export class TerminalDisplay implements Display {
  readonly #scope: ViewHost;
  readonly #chat: ChatLink;
  readonly #closed: (() => void) | undefined;
  readonly #measure: () => void;
  readonly #viewer: Viewer;
  readonly #browsers: Browsers;
  readonly #stages: Stages;
  readonly #quotes: PageQuotes;
  readonly #files = new TemporaryFiles();
  /** What each page was shown as. A comment can come from one that has just gone. */
  readonly #titles = new Map<string, string>();

  #appearance: "dark" | "light";

  constructor(
    scope: ViewHost,
    chat: ChatLink,
    measure: () => void,
    layout: Layout,
    closed?: () => void,
    browsers?: Browsers,
  ) {
    this.#chat = chat;
    this.#closed = closed;
    this.#scope = scope;
    this.#measure = measure;
    this.#appearance = scope.ctx.ui.theme.appearance;
    const source = {
      executable: () => scope.browser,
      online: () => scope.settings.get("artifacts.libraries"),
      scale: pageScale,
      appearance: () => scope.ctx.ui.theme.appearance,
    };
    this.#browsers = browsers ?? new Browsers(scope.agentDir, source);
    this.#browsers.source = source;
    const keyOf = (name: "keys.reply" | "keys.aside"): string => formatKey(scope.settings.get(name));
    this.#quotes = new PageQuotes({
      quote: (quote, aside) => chat.quote(quote, aside),
      writing: (page, draft) => chat.writing?.(page, draft),
      bar: () => ({
        shown: scope.settings.get("replies.bar"),
        reply: keyOf("keys.reply"),
        aside: keyOf("keys.aside"),
      }),
      marked: () => this.#browsers.refreshMarks(),
    });
    this.#browsers.attach({
      saved: (_file, path) => {
        const text = path === undefined ? "The file could not be saved." : `Saved to ${displayPath(path)}`;
        // The user can have put the viewer away right after the click.
        if (this.state === "away") this.#chat.notice(text);
        else this.#viewer.notice(text);
      },
      events: (file, generated) => ({
        moved: (spot) => this.#shows(file, generated) && this.#chat.moved?.(file, spot),
        send: (text) => this.#chat.send(text, this.#titleOf(file)),
        copy: chat.copy,
        open: (address) => void this.#leave(address),
        notice: (text) => this.#shows(file, generated) && this.#viewer.notice(text),
        question: () => scope.requestRender(),
        selecting: () => scope.requestRender(),
        caret: () => this.#shows(file, generated) && this.#viewer.focused && scope.requestRender(),
        ...this.#quotes.events(file, () => this.#titleOf(file)),
      }),
    });
    this.#stages = new Stages(scope, (item) => this.#browsers.for(item.generated));
    this.#viewer = new Viewer({
      scope,
      layout,
      chat,
      stage: (item, host) => this.#stages.make(item, host),
      external: (item) => this.#external(item),
      copy: chat.copy,
      closed: (dismissed) => {
        this.#release(dismissed);
        this.#closed?.();
      },
      invalidated: () => this.#followTheme(),
    });
  }

  get key(): string | undefined {
    return this.#viewer.item?.key;
  }

  get state(): DisplayState {
    return this.#viewer.state;
  }

  moved(): void {
    this.#viewer.moved();
  }

  setVisible(shown: boolean, keyboard: boolean, temporary = false): void {
    this.#viewer.setVisible(shown, keyboard, temporary);
  }

  notice(text: string): void {
    this.#viewer.notice(text);
  }

  mark(quotes: readonly WaitingReply[]): void {
    this.#quotes.mark(quotes);
    const next = quotes.filter((reply) => pictureRegion(reply.passages[0].source.anchor));
    const redraw = next.length || this.#stages.waiting.length;
    this.#stages.waiting = next;
    if (redraw) this.#scope.requestRender();
  }

  settingsChanged(): void {
    this.#browsers.refreshMarks();
  }

  leave(): void {
    if (this.#viewer.focused) this.#viewer.leave();
  }

  warm(generated: boolean): void {
    if (this.state !== "away") void this.#browsers.for(generated).warm();
  }

  async present(view: View<PageItem>, picture: boolean): Promise<ArtifactReport> {
    const { start: item } = view;
    const { path: file, generated } = item;
    this.#openByItself(view);
    const stage =
      this.#shows(file, !!generated) && this.#viewer.stage instanceof PageStage ? this.#viewer.stage : undefined;
    const report = await inspectPage(
      this.#browsers.for(generated).page(file),
      picture,
      (page) => (stage ? stage.refresh(page) : this.#prepare(page)),
      () => this.#placeOf(item),
    );
    // Not before the session knows it from this report: until then the shortcut means the page on show.
    if (report.place === "waiting" && this.#viewer.isOpen) this.#announce(item);
    return report;
  }

  reconcile(): void {
    this.#viewer.reconcile();
  }

  async dispose(): Promise<void> {
    this.#viewer.close();
    await Promise.allSettled([this.#browsers.dispose(), this.#files.dispose()]);
    await this.#stages.release();
  }

  #titleOf(file: string): string {
    const item = this.#viewer.item;
    if (item?.kind === "page" && item.path === file) this.#titles.set(file, item.title);
    return this.#titles.get(file) ?? basename(file);
  }

  #shows(file: string, generated = false): boolean {
    const { item } = this.#viewer;
    return item?.kind === "page" && item.path === file && !!item.generated === generated;
  }

  #placeOf(item: PageItem): ArtifactReport["place"] {
    if (!this.#scope.enabled || !this.#scope.surface.showsPages)
      return { unavailable: "this terminal does not draw pictures." };
    if (!this.#shows(item.path, item.generated)) return "waiting";
    return this.#scope.pane ? "side" : this.#viewer.placement;
  }

  /** Pages and attachments open beside the chat and other pictures over it, unless the viewer is open: then it stays. */
  show(view: View, focus: boolean): void {
    this.#show(view, focus);
  }

  #show(view: View, focus: boolean, placement?: Placement): void {
    if (!this.#scope.surface.showImages)
      return this.#chat.notice("Turn on Show images in Pi's /settings to use the terminal viewer.");
    const { start } = view;
    const viewer = this.#viewer;
    if (!viewer.isOpen) this.#measure();
    const beside = start.kind === "page" || start.kind === "card" || (start.kind === "picture" && start.attached);
    const usual = beside ? "side" : "full";
    viewer.show(view, { focus, placement: placement ?? (viewer.isOpen ? viewer.placement : usual) });
    if (start.kind === "page") this.#browsers.goTo(start, view.passage, view.spot);
    else if (view.passage?.anchor) viewer.stage?.revealRegion?.(view.passage.anchor);
  }

  /** A new artifact opens as the settings say, but never in front of something the user is busy with. */
  #openByItself(view: View<PageItem>): void {
    const item = view.start;
    const viewer = this.#viewer;
    const wanted = this.#scope.settings.get("artifacts.open");
    if (
      this.state === "away" ||
      wanted === "off" ||
      this.#shows(item.path, item.generated) ||
      !this.#scope.enabled ||
      !this.#scope.surface.showsPages
    )
      return;
    if (this.#scope.pane) {
      if (!viewer.stage?.question && !viewer.stage?.inUse) this.#show(view, true, "full");
      return;
    }
    const free = !viewer.isOpen || (viewer.placement === "side" && !viewer.focused);
    const room = wanted === "full" ? !viewer.dialogOpen : viewer.canDock();
    if (free && room) this.#show(view, false, wanted);
  }

  /** The user looks at another page, and learns here that this one is there. */
  #announce({ title }: PageItem): void {
    const key = formatKey(this.#scope.settings.get("keys.viewer"));
    this.#viewer.notice(`“${title}” is ready · ${key ? `${key} shows it` : `${command("view")} or Ctrl+N shows it`}`);
  }

  async #prepare(page: FilePage): Promise<void> {
    const viewer = this.#viewer;
    const area = viewer.area(viewer.canDock() ? "side" : "full");
    const { cellWidth, cellHeight } = cellPixels();
    const scale = pageScale();
    await page.resize(Math.round((area.columns * cellWidth) / scale), Math.round((area.rows * cellHeight) / scale));
    await page.refresh();
  }

  #external(item: MediaItem): StageButton | undefined {
    const button = (label: string, open: () => Promise<unknown>): StageButton => ({
      label,
      run: () => void open().catch(() => this.#viewer.notice("It could not be opened.")),
    });
    switch (item.kind) {
      case "page":
        return button(isWebPage(item.path) ? "Browser" : "Open", () => this.#openPage(item.path));
      case "picture":
        return button("Open", async () => {
          if (item.data === undefined && item.file === item.path) return this.#scope.openOutside(item.file);
          const kept =
            item.path &&
            (await access(item.path).then(
              () => item.path,
              () => undefined,
            ));
          if (item.data === undefined) return this.#scope.openOutside(kept || item.file);
          const name = `picture.${item.mimeType.replace(/^image\//, "")}`;
          await this.#scope.openOutside(kept || (await this.#files.write(name, Buffer.from(item.data, "base64"))));
        });
      case "link":
        return /^https?:/i.test(item.href) ? button("Open", () => this.#scope.openAddress(item.href)) : undefined;
      case "card":
        return button("Open", () => this.#scope.openOutside(item.path));
      case "diagram":
        return undefined;
    }
  }

  /** The file itself, or for a page that needs Pi a version that works without it. */
  async #openPage(path: string): Promise<void> {
    const { browserDocument } = await import("../documents/document.ts");
    const page = await browserDocument(path);
    const name = `${basename(path).replace(/\.\w+$/, "")}.html`;
    await this.#scope.openOutside(page === undefined ? path : await this.#files.write(name, page));
  }

  /** Opens an address of a page in the user's browser, and says which: a page can put anything into one. */
  async #leave(address: string): Promise<void> {
    const opened = await this.#scope.openAddress(address);
    this.#viewer.notice(opened ? `Opened ${address}` : "The address could not be opened.");
  }

  #followTheme(): void {
    const { appearance } = this.#scope.ctx.ui.theme;
    if (appearance === this.#appearance) return;
    this.#appearance = appearance;
    this.#browsers.refreshAppearance();
  }

  /** A cleanup that cannot be verified is said once, and the next view starts afresh. */
  #release(dismissed: boolean): void {
    const pages = dismissed && !this.#scope.pane ? this.#browsers.release() : undefined;
    void Promise.all([this.#stages.release(), pages]).catch(() => {
      const message = "The viewer's browser cleanup could not be verified; the next view starts a new one.";
      this.#chat.notice(message);
    });
  }
}

const isWebPage = (path: string): boolean => {
  const reader = fileType(path)?.reader;
  return reader === "web" || reader === "markdown" || reader === "drawing";
};
