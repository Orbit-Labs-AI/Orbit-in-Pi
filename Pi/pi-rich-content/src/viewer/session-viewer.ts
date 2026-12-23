import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { copyToClipboard } from "@earendil-works/pi-coding-agent";
import type { ArtifactPage, ArtifactReport } from "../artifacts/report.ts";
import { stateFolder } from "../artifacts/store.ts";
import type { FilePage } from "../browser/page.ts";
import { PageBrowser } from "../browser/pages.ts";
import { browserDocument } from "../documents/document.ts";
import { displayPath } from "../files/names.ts";
import { TemporaryFiles } from "../files/temporary.ts";
import { fileType } from "../files/types.ts";
import type { SessionScope } from "../host/scope.ts";
import { command, IDENTITY } from "../identity.ts";
import type { VisualSource } from "../pictures/visual-types.ts";
import { cellPixels, pageScale } from "./cells.ts";
import { fileItem, markdownMedia, pictureItem, sessionMedia, type MediaItem, type PageItem } from "./media.ts";
import { Outbox } from "./outbox.ts";
import { PageStage } from "./stage-page.ts";
import type { StageButton } from "./stage.ts";
import { Stages } from "./stages.ts";
import { Viewer, type Placement } from "./viewer.ts";

const READY_MS = 15_000;

function within(task: Promise<unknown>, ms: number): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  return Promise.race([task, limit]).finally(() => clearTimeout(timer));
}

/** A click leaves the keyboard in the chat, where the user may be writing; a key or a command brings it along. */
type OpenedBy = "click" | "key";

/** The viewer of one session, and everything that opens something in it. */
export class SessionViewer {
  readonly #scope: SessionScope;
  readonly #measure: () => void;
  readonly #viewer: Viewer;
  readonly #filesBrowser: PageBrowser;
  readonly #artifactsBrowser: PageBrowser;
  readonly #stages: Stages;
  readonly #outbox: Outbox;
  readonly #files = new TemporaryFiles();
  /** The artifact being shown before its result is in the session. */
  #latest: PageItem | undefined;
  #known: { leaf: string | null; latest: PageItem | undefined; items: readonly MediaItem[] } | undefined;
  #appearance: "dark" | "light";

  /** `measure` asks the terminal for the size of its cells; an answer with news makes Pi draw everything anew. */
  constructor(scope: SessionScope, { measure }: { measure(): void }) {
    this.#scope = scope;
    this.#measure = measure;
    this.#appearance = scope.ctx.ui.theme.appearance;
    this.#outbox = new Outbox(scope, (text) => this.#viewer.notice(text));
    // Chrome applies proxy and DNS rules to the whole process, not to individual tabs.
    const browser = (generated: boolean) =>
      new PageBrowser({
        executable: () => scope.browser,
        online: () => generated && scope.settings.get("artifacts.libraries"),
        scale: pageScale,
        appearance: () => scope.ctx.ui.theme.appearance,
        stateFolder: stateFolder(scope.agentDir),
        saved: (_file, path) =>
          this.#viewer.notice(path === undefined ? "The file could not be saved." : `Saved to ${displayPath(path)}`),
        events: (file) => ({
          send: (text) => this.#outbox.send({ file, title: this.#titleOf(file) }, text),
          copy: (text) => void this.#copy(text),
          open: (address) => void this.#leave(address),
          notice: (text) => this.#shows(file, generated) && this.#viewer.notice(text),
          question: () => scope.requestRender(),
          caret: () => this.#shows(file, generated) && this.#viewer.focused && scope.requestRender(),
        }),
      });
    this.#filesBrowser = browser(false);
    this.#artifactsBrowser = browser(true);
    this.#stages = new Stages(scope, (item) => this.#browser(item));
    this.#viewer = new Viewer({
      scope,
      stage: (item, host) => this.#stages.make(item, host),
      external: (item) => this.#external(item),
      copy: (text) => void this.#copy(text),
      closed: () => this.#release(),
      invalidated: () => this.#followTheme(),
    });
  }

  messageStart(message: { role: string; content?: unknown }): void {
    this.#outbox.messageStart(message);
  }

  /** The shortcut: closes the viewer, or opens it on the draft's pictures if it has any, else on the session's latest. */
  toggle(): void {
    if (this.#viewer.isOpen) {
      this.#viewer.close();
      return;
    }
    const draft = markdownMedia("draft", this.#scope.ctx.ui.getEditorText());
    if (draft.length) this.openItems(draft, { by: "key" });
    else this.openSession();
  }

  openSession(): void {
    const latest = this.#items().at(-1);
    if (latest) this.#open(() => this.#items(), latest, "key");
    else
      this.#scope.notify(
        `Nothing to view yet: no picture, diagram or artifact in this session. Try ${command("view demo")}.`,
      );
  }

  openMarkdown(markdown: string): void {
    this.openItems(markdownMedia("markdown", markdown), { by: "key" });
  }

  openItems(
    items: readonly MediaItem[],
    { by, start = items[0] }: { by: OpenedBy; start?: MediaItem | undefined },
  ): void {
    if (start) this.#open(() => items, start, by);
  }

  /** A file the user clicked, wherever its link stood; one the session showed already is found among the rest. */
  async openFile(path: string): Promise<void> {
    const items = this.#items();
    const known = items.findLast((item) => item.kind === "page" && !item.generated && item.path === path);
    if (known) this.#open(() => this.#items(), known, "click");
    else this.openItems([await fileItem(path)], { by: "click" });
  }

  openVisual({ kind, source }: VisualSource): void {
    const items = this.#items();
    const known = items.findLast((item) =>
      kind === "mermaid"
        ? item.kind === "diagram" && item.source === source
        : item.kind === "link" && item.href === source,
    );
    const alone: MediaItem =
      kind === "mermaid"
        ? { kind: "diagram", key: "clicked", title: "Mermaid", source }
        : { kind: "link", key: "clicked", title: "Picture", href: source };
    this.#openKnown(known, alone);
  }

  /** A click on a picture in the transcript; one the session does not hold is shown alone. */
  openPicture(data: string, mimeType: string): void {
    const known = pictureItem(this.#items(), data);
    this.#openKnown(known, { kind: "picture", key: "clicked", title: "Picture", data, mimeType });
  }

  /** Shows a new or changed artifact as the settings say, and tells the model what became of it. */
  async present({ file, title, generated }: ArtifactPage, wants: { picture: boolean }): Promise<ArtifactReport> {
    const item: PageItem = { kind: "page", key: `page:${file}`, title, path: file, generated, pictures: [] };
    this.#latest = item;
    this.#openByItself(item);
    const stage =
      this.#shows(file, generated) && this.#viewer.stage instanceof PageStage ? this.#viewer.stage : undefined;
    let page: FilePage | undefined;
    let kept = false;
    try {
      page = await this.#browser(item).page(file);
      kept = !(await page.stale());
      // A page that asks something does nothing else until it is answered; a changed file replaces it, question and all.
      if (!kept) await page.settle();
      if (!page.waiting) {
        await within(stage ? stage.refresh(page) : this.#prepare(page), READY_MS);
        await page.drawn();
      }
      const { text, ...size } = await page.describe();
      const picture = wants.picture ? await page.picture().catch(() => undefined) : undefined;
      return { place: this.#placeOf(item), problems: page.problems, size, kept, ...(picture ? { picture } : { text }) };
    } catch (error) {
      return { place: { unavailable: whyNot(error, page) }, problems: page?.problems ?? [], kept };
    }
  }

  reconcile(): void {
    this.#viewer.reconcile();
  }

  async dispose(): Promise<void> {
    this.#viewer.close();
    await Promise.allSettled([this.#filesBrowser.dispose(), this.#artifactsBrowser.dispose(), this.#files.dispose()]);
    await this.#stages.release();
  }

  /** Asked in every frame while the viewer is open, and as long as the session is where it was the answer stays. */
  #items(): readonly MediaItem[] {
    const { sessionManager } = this.#scope.ctx;
    const leaf = sessionManager.getLeafId();
    const latest = this.#latest;
    if (this.#known?.leaf === leaf && this.#known.latest === latest) return this.#known.items;
    const shown = sessionMedia(sessionManager.getBranch());
    const items = !latest || shown.some((item) => item.key === latest.key) ? shown : [...shown, latest];
    this.#known = { leaf, latest, items };
    return items;
  }

  #browser(item: PageItem): PageBrowser {
    return item.generated ? this.#artifactsBrowser : this.#filesBrowser;
  }

  #titleOf(file: string): string | undefined {
    return this.#items().findLast((item) => item.kind === "page" && item.path === file)?.title;
  }

  get #usable(): boolean {
    return this.#scope.enabled && this.#scope.surface.showImages;
  }

  #shows(file: string, generated = false): boolean {
    const { item } = this.#viewer;
    return item?.kind === "page" && item.path === file && !!item.generated === generated;
  }

  #placeOf(item: PageItem): ArtifactReport["place"] {
    if (!this.#scope.enabled || !this.#scope.surface.showsPages)
      return { unavailable: "this terminal does not draw pictures." };
    return this.#shows(item.path, item.generated) ? this.#viewer.placement : "waiting";
  }

  #open(items: () => readonly MediaItem[], start: MediaItem, by: OpenedBy): void {
    if (this.#usable) this.#show(items, start, by === "key");
    else this.#scope.notify(`Turn on ${IDENTITY.product} and Pi's Show images setting to use the viewer.`);
  }

  /** Among everything the session showed if it is there, else alone. */
  #openKnown(known: MediaItem | undefined, alone: MediaItem): void {
    this.#open(() => (known ? this.#items() : [alone]), known ?? alone, "click");
  }

  /** Pages and attachments open beside the chat and other pictures over it, unless the viewer is open: then it stays. */
  #show(items: () => readonly MediaItem[], start: MediaItem, focus: boolean, placement?: Placement): void {
    const viewer = this.#viewer;
    if (!viewer.isOpen) this.#measure();
    const beside = start.kind === "page" || start.kind === "card" || (start.kind === "picture" && start.attached);
    const usual = beside ? "side" : "full";
    viewer.show({ items, start }, { focus, placement: placement ?? (viewer.isOpen ? viewer.placement : usual) });
  }

  /** A new artifact opens as the settings say, but never in front of something the user is busy with. */
  #openByItself(item: PageItem): void {
    const viewer = this.#viewer;
    const wanted = this.#scope.settings.get("artifacts.open");
    if (
      wanted === "off" ||
      this.#shows(item.path, item.generated) ||
      !this.#scope.enabled ||
      !this.#scope.surface.showsPages
    )
      return;
    const free = !viewer.isOpen || (viewer.placement === "side" && !viewer.focused);
    const room = wanted === "full" ? !viewer.dialogOpen : viewer.canDock();
    if (free && room) this.#show(() => this.#items(), item, false, wanted);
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
          const kept =
            item.path &&
            (await readFile(item.path).then(
              () => item.path,
              () => undefined,
            ));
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
    const page = await browserDocument(path);
    const name = `${basename(path).replace(/\.\w+$/, "")}.html`;
    await this.#scope.openOutside(page === undefined ? path : await this.#files.write(name, page));
  }

  /** Opens an address of a page in the user's browser, and says which: a page can put anything into one. */
  async #leave(address: string): Promise<void> {
    const opened = await this.#scope.openAddress(address);
    this.#viewer.notice(opened ? `Opened ${address}` : "The address could not be opened.");
  }

  async #copy(text: string): Promise<void> {
    const copied = await copyToClipboard(text).then(
      () => true,
      () => false,
    );
    this.#viewer.notice(copied ? "Copied" : "The clipboard is unavailable.");
  }

  #followTheme(): void {
    const { appearance } = this.#scope.ctx.ui.theme;
    if (appearance === this.#appearance) return;
    this.#appearance = appearance;
    void this.#filesBrowser.refreshAppearance();
    void this.#artifactsBrowser.refreshAppearance();
  }

  /** A cleanup that cannot be verified is said once, and the next view starts afresh. */
  #release(): void {
    void this.#stages.release().catch(() => {
      const message = "The viewer's browser cleanup could not be verified; the next view starts a new one.";
      this.#scope.notify(message, "warning");
    });
  }
}

const isWebPage = (path: string): boolean => {
  const reader = fileType(path)?.reader;
  return reader === "web" || reader === "markdown" || reader === "drawing";
};

function whyNot(error: unknown, page: FilePage | undefined): string {
  if (error instanceof Error && /browser is required|absolute path/.test(error.message))
    return "it needs an installed Chrome or Chromium.";
  if (!page) return "Chrome could not open it.";
  return page.waiting ? "it waits for the user to answer a question." : "it does not respond.";
}
