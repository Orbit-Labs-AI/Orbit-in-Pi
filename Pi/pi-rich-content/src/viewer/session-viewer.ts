import { existsSync } from "node:fs";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { resultIn, type ArtifactPage, type ArtifactReport } from "../artifacts/report.ts";
import type { PassagePlace } from "../browser/page-replies.ts";
import type { SessionScope } from "../host/scope.ts";
import { command, IDENTITY } from "../identity.ts";
import { errorMessage } from "../kit/text.ts";
import type { VisualSource } from "../pictures/visual-types.ts";
import type { PageReply } from "../replies/page-quotes.ts";
import { pictureRegion } from "../replies/picture-region.ts";
import type { WaitingReply } from "../replies/reply.ts";
import type { ChatLink } from "./chat-link.ts";
import type { Display, DisplayState, View } from "./display.ts";
import {
  artifactItem,
  fileItem,
  markdownMedia,
  pictureItem,
  sessionMedia,
  type MediaItem,
  type PageItem,
} from "./media.ts";
import { Outbox } from "./outbox.ts";
import { matchesSaved, type LeftView } from "./saved-view.ts";

/**
 * A click leaves the keyboard in the chat, where the user may be writing; a key or a command brings it along. The shortcut
 * that takes a viewer out again gives it to whoever had it.
 */
type OpenedBy = "click" | "key" | "return";

/** What the chat does with a passage of a page, and what the user, who is still in the viewer, gets to hear of it. */
export type TakeQuote = (quote: PageReply, aside: boolean) => string;

/** An artifact that is being shown: the session has no result of it yet. */
interface UnderWay {
  readonly item: PageItem;
  /** The session's last entry when it began. */
  readonly after: string | null;
}

/** Until its result is there, also one that failed, or the user has gone back to before it. */
function isUnderWay({ after }: UnderWay, branch: readonly SessionEntry[]): boolean {
  const at = branch.findIndex(({ id }) => id === after);
  return (after === null || at >= 0) && !branch.slice(at + 1).some(resultIn);
}

export class SessionViewer {
  readonly #scope: SessionScope;
  readonly #display: Display;
  readonly #outbox: Outbox;
  #latest: UnderWay | undefined;
  /** The artifact that waits because the user is busy in an open page. */
  #unseen: PageItem | undefined;
  #known: { leaf: string | null; latest: UnderWay | undefined; items: readonly MediaItem[] } | undefined;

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
      copy: (text) =>
        void scope.copy(text).then(
          () => this.#display.notice("Copied"),
          () => this.#display.notice("The clipboard is unavailable."),
        ),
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

  move(): Promise<void> | undefined {
    return this.#display.move?.();
  }

  reseat(): void {
    this.#display.reseat?.();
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
      const unseen = this.#items().find(({ key }) => key === this.#unseen?.key);
      if (unseen) return this.#open(() => this.#items(), unseen, away ? "return" : "key");
      return this.#display.setVisible(away, !this.#writing);
    }
    const draft = markdownMedia("draft", this.#scope.ctx.ui.getEditorText());
    if (draft.length) return this.openItems(draft, { by: "key" });
    return this.openSession();
  }

  branchChanged(): void {
    this.#latest = this.#unseen = undefined;
  }

  showing(key: string): boolean {
    return this.state === "shown" && this.#display.key === key;
  }

  /** Only toggle the named page. A draft picture or a newer attachment is not that page. */
  openArtifact(key: string): void | Promise<void> {
    if (this.state !== "closed" && this.#display.key === key)
      return this.#display.setVisible(this.state === "away", false);
    const page = this.#saved().find((item) => item.kind === "page" && item.key === key);
    if (page) return this.#open(() => this.#items(), page, "click");
    this.#scope.notify("This artifact is no longer on the current branch.", "warning");
  }

  openSession(): void | Promise<void> {
    const latest = this.#items().at(-1);
    if (latest) return this.#open(() => this.#items(), latest, "key");
    this.#scope.notify(
      `Nothing to view yet: no picture, diagram or artifact in this session. Try ${command("view demo")}.`,
    );
  }

  /** Shows what was in view when the session ended, where it stood; false if it is not there any more. */
  async reopen(left: LeftView): Promise<boolean> {
    const { path, stand, title, spot } = left;
    const known = this.#saved().find((item) => matchesSaved(item, left));
    const file = known?.kind === "page" || known?.kind === "card" ? known.path : known ? undefined : path;
    if (file !== undefined && !existsSync(file)) {
      this.#scope.notify(`The viewer had “${title}” open. Its file is gone: ${file}`);
      return false;
    }
    const start = known ?? (path === undefined ? undefined : await fileItem(path));
    if (!start) return false;
    const view = this.#view(() => (known ? this.#items() : [start]), start);
    await this.#display.show({ ...view, spot }, false, { ...stand, full: false });
    return true;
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
  async openFile(path: string | undefined, passage?: PassagePlace): Promise<void> {
    const region = pictureRegion(passage?.anchor);
    if (region?.item) {
      const original = this.#items().find(
        (item) =>
          item.key === region.item && (item.kind === "picture" || item.kind === "diagram" || item.kind === "link"),
      );
      if (original) return this.#open(() => this.#items(), original, "click", passage);
    }
    if (!path) return this.#scope.notify("The picture is no longer in this chat.");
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
  async present(artifact: ArtifactPage, wants: { picture: boolean }, signal?: AbortSignal): Promise<ArtifactReport> {
    signal?.throwIfAborted();
    const item = artifactItem(artifact);
    this.#latest = { item, after: this.#scope.ctx.sessionManager.getLeafId() };
    const report = await this.#display.present(
      this.#view(() => this.#items(), item),
      wants.picture,
    );
    // A stopped call leaves its page loading, but a late report must not replace the waiting page or the tray.
    signal?.throwIfAborted();
    this.#unseen = report.place === "waiting" && this.#display.state !== "closed" ? item : undefined;
    return report;
  }

  reconcile(): void {
    this.#display.reconcile();
  }

  /** The passages that wait at the prompt: those of pages are marked where they stand. */
  mark(quotes: readonly WaitingReply[]): void {
    this.#display.mark(
      quotes.filter(({ passages }) =>
        passages.every(({ source }) => source.kind !== "answer" && (source.path || pictureRegion(source.anchor))),
      ),
    );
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
    if (this.#known?.leaf === leaf && this.#known.latest === this.#latest) return this.#known.items;
    const branch = sessionManager.getBranch();
    if (this.#latest && !isUnderWay(this.#latest, branch)) this.#latest = undefined;
    const latest = this.#latest;
    const shown = sessionMedia(branch);
    const items = !latest || shown.some(({ key }) => key === latest.item.key) ? shown : [...shown, latest.item];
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
