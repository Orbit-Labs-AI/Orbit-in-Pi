import type { ArtifactPage, ArtifactReport } from "../artifacts/report.ts";
import type { PassagePlace } from "../browser/page-replies.ts";
import type { SessionScope } from "../host/scope.ts";
import { command, IDENTITY } from "../identity.ts";
import { errorMessage } from "../kit/text.ts";
import type { VisualSource } from "../pictures/visual-types.ts";
import type { Quote, WaitingQuote } from "../replies/quote.ts";
import type { ChatLink } from "./chat-link.ts";
import type { Display, DisplayState, View } from "./display.ts";
import { fileItem, markdownMedia, pictureItem, sessionMedia, type MediaItem, type PageItem } from "./media.ts";
import { Outbox } from "./outbox.ts";

/**
 * A click leaves the keyboard in the chat, where the user may be writing; a key or a command brings it along. The shortcut
 * that takes a viewer out again gives it to whoever had it.
 */
type OpenedBy = "click" | "key" | "return";

/** What the chat does with a passage of a page, and what the user, who is still in the viewer, gets to hear of it. */
export type TakeQuote = (quote: Quote, aside: boolean) => string;

export class SessionViewer {
  readonly #scope: SessionScope;
  readonly #display: Display;
  readonly #outbox: Outbox;
  /** The artifact being shown before its result is in the session. */
  #latest: PageItem | undefined;
  /** The artifact that waits because the user is busy in an open page. */
  #unseen: PageItem | undefined;
  #known: { leaf: string | null; latest: PageItem | undefined; items: readonly MediaItem[] } | undefined;

  readonly #draft: (() => readonly MediaItem[]) | undefined;
  #combined: { saved: readonly MediaItem[]; text: string; items: readonly MediaItem[] } | undefined;

  constructor(
    scope: SessionScope,
    display: (chat: ChatLink) => Display,
    quote: TakeQuote,
    waiting?: PageItem,
    draft?: () => readonly MediaItem[],
  ) {
    this.#draft = draft;
    this.#scope = scope;
    this.#unseen = waiting;
    this.#outbox = new Outbox(scope, (text) => this.#display.notice(text));
    this.#display = display({
      send: (text, title) => this.#outbox.send(text, title),
      quote: (passage, aside) => this.#display.notice(quote(passage, aside)),
      notice: (text) => scope.notify(text),
      toggle: () => void Promise.resolve(this.toggle()).catch((error) => scope.notify(errorMessage(error), "warning")),
    });
  }

  /** A reloaded extension resumes navigation in the session without sending the item again. */
  gallery(key: string): View | undefined {
    const item = this.#items().find((entry) => entry.key === key);
    return item && this.#view(() => this.#items(), item);
  }

  get state(): DisplayState {
    return this.#display.state;
  }

  warm(generated: boolean): void | Promise<void> {
    if (this.#scope.enabled) return this.#display.warm(generated);
  }

  cancelWarm(): void {
    this.#display.cancelWarm?.();
  }

  settingsChanged(): void {
    this.#display.settingsChanged?.();
  }

  messageStart(message: { role: string; content?: unknown }): void {
    this.#outbox.messageStart(message);
  }

  /** A waiting artifact comes first. Otherwise restore exactly what the user put away, even outside the gallery. */
  toggle(): void | Promise<void> {
    const { state } = this.#display;
    if (state !== "closed") {
      const away = state === "away";
      if (this.#unseen) return this.#open(() => this.#items(), this.#unseen, away ? "return" : "key");
      return this.#display.setVisible(away, !this.#writing);
    }
    const draft = markdownMedia("draft", this.#scope.ctx.ui.getEditorText());
    if (draft.length) return this.openItems(draft, { by: "key" });
    return this.openSession();
  }

  openSession(): void | Promise<void> {
    const latest = this.#items().at(-1);
    if (latest) return this.#open(() => this.#items(), latest, "key");
    this.#scope.notify(
      `Nothing to view yet: no picture, diagram or artifact in this session. Try ${command("view demo")}.`,
    );
  }

  openMarkdown(markdown: string): void | Promise<void> {
    return this.openItems(markdownMedia("markdown", markdown), { by: "key" });
  }

  openItems(
    items: readonly MediaItem[],
    { by, start = items[0] }: { by: OpenedBy; start?: MediaItem | undefined },
  ): void | Promise<void> {
    if (!start) return;
    const known = "label" in start && this.#items().some((item) => item.key === start.key);
    return this.#open(known ? () => this.#items() : () => items, start, by);
  }

  /** A file the user clicked, wherever its link stood; one the session showed already is found among the rest. */
  async openFile(path: string, passage?: PassagePlace): Promise<void> {
    // A passage may be from a page of the model, which only the session knows to be one.
    const known = this.#items().findLast(
      (item) => item.kind === "page" && item.path === path && (passage || !item.generated),
    );
    const start = known ?? (await fileItem(path));
    return this.#open(() => (known ? this.#items() : [start]), start, "click", passage);
  }

  openVisual({ kind, source }: VisualSource): void | Promise<void> {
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
    return this.#openKnown(known, alone);
  }

  /** A click on a picture in the transcript; one the session does not hold is shown alone. */
  openPicture(data: string, mimeType: string): void | Promise<void> {
    const known = pictureItem(this.#items(), data);
    return this.#openKnown(known, { kind: "picture", key: "clicked", title: "Picture", data, mimeType });
  }

  /** Shows a new or changed artifact as the settings say, and tells the model what became of it. */
  async present({ file, title, generated }: ArtifactPage, wants: { picture: boolean }): Promise<ArtifactReport> {
    const item: PageItem = { kind: "page", key: `page:${file}`, title, path: file, generated, pictures: [] };
    this.#latest = item;
    const report = await this.#display.present(
      this.#view(() => this.#items(), item),
      wants.picture,
    );
    this.#unseen = report.place === "waiting" && this.#display.state !== "closed" ? item : undefined;
    return report;
  }

  reconcile(): void {
    this.#display.reconcile();
  }

  /** The passages that wait at the prompt: those of pages are marked where they stand. */
  mark(quotes: readonly WaitingQuote[]): void {
    this.#display.mark(quotes.filter(({ source }) => source.path));
  }

  /** The user goes on in the chat: a viewer that shares its keyboard gives it back. */
  leave(): void {
    this.#display.leave?.();
  }

  dispose(reload = false): Promise<void> {
    return this.#display.dispose(reload, this.#unseen);
  }

  /** Asked in every frame while the viewer is open, and as long as the session is where it was the answer stays. */
  #items(): readonly MediaItem[] {
    const saved = this.#saved();
    if (!this.#draft) return saved;
    const text = this.#scope.ctx.ui.getEditorText();
    if (this.#combined?.saved === saved && this.#combined.text === text) return this.#combined.items;
    const draft = this.#draft();
    const items = draft.length
      ? [...saved, ...draft.filter((item) => !saved.some(({ key }) => key === item.key))]
      : saved;
    this.#combined = { saved, text, items };
    return items;
  }

  #saved(): readonly MediaItem[] {
    const { sessionManager } = this.#scope.ctx;
    const leaf = sessionManager.getLeafId();
    const latest = this.#latest;
    if (this.#known?.leaf === leaf && this.#known.latest === latest) return this.#known.items;
    const shown = sessionMedia(sessionManager.getBranch());
    const items = !latest || shown.some((item) => item.key === latest.key) ? shown : [...shown, latest];
    this.#known = { leaf, latest, items };
    return items;
  }

  #view<T extends MediaItem>(items: () => readonly MediaItem[], start: T): View<T> {
    return {
      start,
      count: () => items().length,
      index: (key) => items().findIndex((item) => item.key === key),
      select: (index, selected) => {
        const item = items().at(index);
        if (!item) return;
        this.#seen(item);
        selected(item);
      },
    };
  }

  #seen(item: MediaItem): void {
    if (item.key === this.#unseen?.key) this.#unseen = undefined;
  }

  #open(
    items: () => readonly MediaItem[],
    start: MediaItem,
    by: OpenedBy,
    passage?: PassagePlace,
  ): void | Promise<void> {
    if (!this.#scope.enabled) return this.#scope.notify(`Turn on ${IDENTITY.product} to use the viewer.`);
    this.#seen(start);
    const view = { ...this.#view(items, start), passage };
    if (this.#display.state !== "away") return this.#display.show(view, by === "key");
    const free = !this.#writing;
    void this.#display.setVisible(true, free && by !== "click");
    return this.#display.show(view, free && by === "key");
  }

  /** A viewer that comes back leaves the keyboard at a prompt somebody is writing. */
  get #writing(): boolean {
    return this.#scope.ctx.ui.getEditorText() !== "";
  }

  /** Among everything the session showed if it is there, else alone. */
  #openKnown(known: MediaItem | undefined, alone: MediaItem): void | Promise<void> {
    return this.#open(() => (known ? this.#items() : [alone]), known ?? alone, "click");
  }
}
