import { artifactIn } from "../artifacts/report.ts";
import type { PassagePlace } from "../browser/page-replies.ts";
import { ChatMarks, type Mark } from "../host/chat-marks.ts";
import type { SessionScope } from "../host/scope.ts";
import { chatArea, type DrawnScreen, type Layout } from "../host/selected-rows.ts";
import { placeIn, type ChatPlace, type MouseReport } from "../host/selections.ts";
import { errorMessage, plainText } from "../kit/text.ts";
import type { Content } from "../messages/content.ts";
import { answerText, lastAnswer } from "../messages/last-answer.ts";
import { Asides } from "./asides.ts";
import { ChatPassages } from "./chat-passages.ts";
import { ChatSelection } from "./chat-selection.ts";
import { CommentBox, type Draft } from "./comment-box.ts";
import { Mailbox } from "./mailbox.ts";
import { pictureRegion } from "./picture-region.ts";
import {
  gistOf,
  MAX_COMMENT_BYTES,
  type Passage,
  type Reply,
  type WaitingReplies,
  type WaitingReply,
} from "./reply.ts";
import { SelectionBar } from "./selection-bar.ts";

interface RepliesHost {
  /** The replies at the prompt, which owns them. */
  readonly waiting: WaitingReplies;
  /** Shows the page or document a passage is from. */
  open(path: string | undefined, passage: PassagePlace): void;
  /** Gives the chat the keyboard, which a viewer beside it may have. */
  focus(): void;
  repaint(): void;
}

/** A passage of the chat that is answered to, and what is said about it. */
interface ReplyMark extends Mark {
  readonly draft?: Draft;
  readonly passage?: Passage;
}

/** What an open box stands beside: a passage, or where that was selected if it cannot be found again. */
interface Beside {
  readonly passage: Passage;
  readonly place?: ChatPlace | undefined;
}

/** Answers to a passage of the chat: at the prompt with a comment, or in a side conversation. */
export class Replies {
  readonly asides: Asides;
  readonly #scope: SessionScope;
  readonly #host: RepliesHost;
  readonly #mailbox: Mailbox;
  readonly #passages: ChatPassages;
  readonly #bar: SelectionBar;
  readonly #box: CommentBox;
  readonly #marks: ChatMarks<ReplyMark>;
  readonly #unlisten: readonly (() => void)[];
  #beside: Beside | undefined;
  /** Comments that are being written in pages of the viewer. It can be gone before they are saved. */
  readonly #elsewhere = new Map<string, Draft>();
  #choosing: ChatSelection | undefined;
  #lastPoint: MouseReport | undefined;
  /** The column where the user let go of a selection. */
  #column = 0;
  /** What the model says since the user spoke, as far as it has come. */
  #answer: { readonly content: Exclude<Content, string>; readonly complete: boolean } | undefined;

  constructor(scope: SessionScope, host: RepliesHost) {
    this.#scope = scope;
    this.#host = host;
    const reply = (letter: Reply): boolean => host.waiting.add(letter);
    this.#mailbox = new Mailbox(scope, { reply, arrived: () => this.asides.returnKeyboard() });
    this.asides = new Asides(scope, { reply, repaint: () => host.repaint() }, this.#mailbox);
    const { surface } = scope;
    const events = {
      pointer: (event: MouseReport) => {
        this.#lastPoint = event;
        const altPress = (event.button & 8) !== 0 && !event.release && (event.button & 32) === 0;
        return (altPress ? this.#selection : this.#choosing)?.pointer(event) ?? false;
      },
      pressed: (x: number, y: number) => {
        this.#bar.pressed(x, y);
        if (this.#marks.at(x, y)?.draft?.passages !== this.#box.draft?.passages) this.#box.pressed(x, y);
      },
      made: (x: number) => {
        this.#column = x;
        host.focus();
        if (scope.settings.get("replies.bar")) this.#bar.show(x);
      },
      clicked: (x: number, y: number) => {
        const mark = this.#marks.at(x, y);
        if (mark?.draft && mark.passage) this.#write(mark.draft, { passage: mark.passage }, x);
        return mark !== undefined;
      },
    };
    this.#passages = new ChatPassages(events, () => (surface.fullscreen ? surface.screen : undefined));
    const { theme } = scope.ctx.ui;
    this.#marks = new ChatMarks<ReplyMark>({
      marks: (layout) => this.#marked(layout),
      background: () => theme.getBgAnsi("selectedBg"),
      badge: (label) => theme.inverse(theme.fg("accent", theme.bold(label))),
    });
    this.#box = new CommentBox(scope, {
      place: () => this.#place,
      save: (draft) => {
        const { kept, notice } = this.#save(draft);
        if (kept) this.#choosing?.saved(draft);
        return kept ? undefined : notice;
      },
      remove: ({ id, passages }) => {
        if (id !== undefined) host.waiting.remove(id, passages);
      },
      show: ({ passages }) => {
        // From one passage to the next, for a comment on several.
        const next = passages[passages.findIndex((passage) => passage === this.#beside?.passage) + 1] ?? passages[0];
        this.#beside = { passage: next };
        this.show(next);
      },
    });
    this.#unlisten = [
      host.waiting.onOpen((reply) => this.#write(reply)),
      host.waiting.onChange(() => scope.requestRender()),
    ];
    const { settings } = scope;
    this.#bar = new SelectionBar(scope, this.#passages, [
      { label: "Reply", key: settings.get("keys.reply"), run: this.#press(() => this.reply()) },
      {
        label: this.asides.isAside ? "Send back" : "Ask aside",
        key: settings.get("keys.aside"),
        run: this.#press(() => this.aside()),
      },
      { label: "Select", key: settings.get("keys.select"), run: this.#press(() => this.select()) },
    ]);
  }

  #press(act: () => Promise<void>): () => void {
    return () => void act().catch((error: unknown) => this.#scope.notify(errorMessage(error), "warning"));
  }

  get #selection(): ChatSelection {
    return (this.#choosing ??= new ChatSelection(this.#scope, this.#passages, {
      writing: () => !!this.#box.draft,
      focus: () => this.#host.focus(),
      reply: this.#press(() => this.reply()),
      aside: this.#press(() => this.aside()),
      side: this.asides.isAside ? "Send back" : "Ask aside",
    }));
  }

  async select(): Promise<void> {
    if (!this.#scope.enabled || this.#box.draft) return;
    if (!this.#scope.surface.fullscreen) return this.reply();
    this.#bar.hide();
    if (this.#choosing?.active) this.#choosing.close();
    else this.#selection.open(this.#lastPoint);
  }

  /** The session draws from here on. */
  begin(reloaded: boolean): void {
    this.asides.begin(reloaded);
    this.#mailbox.listen();
  }

  /** A message begins, goes on or ends. */
  hear({ content, role }: { readonly role: string; readonly content?: unknown }, complete = false): void {
    if (role === "user") this.#answer = undefined;
    // SAFETY: an answer has blocks as its content.
    if (role === "assistant") this.#answer = { content: content as Exclude<Content, string>, complete };
  }

  /** The prompt can take passages again, after it held a command. */
  collect(): void {
    this.#mailbox.collect();
  }

  /** The viewer can be in another process. If the chat refuses a comment after handoff, open it here still unsaved. */
  fromPage(draft: Draft): string {
    if (draft.passages.every(({ source }) => source.kind === "document" && pictureRegion(source.anchor))) {
      this.#host.focus();
      if (draft.id !== undefined)
        return this.#host.waiting.open(draft.id, draft.passages)
          ? "Edit your comment in the chat"
          : "This reply is no longer at your prompt";
      if (!this.#box.draft) {
        this.#write(draft);
        return "Write your comment in the chat";
      }
    }
    const { kept, notice } = this.#save(draft);
    if (kept || !draft.comment) return notice;
    if (!this.#box.draft && this.#scope.live) {
      this.#host.focus();
      if (this.#box.open({ ...draft, comment: "" }, 0, draft.comment)) {
        this.#beside = undefined;
        return "Could not save. Your comment is open in the chat.";
      }
    }
    this.#notKept(draft.comment);
    return notice;
  }

  writing(page: string, draft: Draft | undefined): void {
    if (draft) this.#elsewhere.set(page, draft);
    else this.#elsewhere.delete(page);
  }

  viewerGone(): void {
    const drafts = [...this.#elsewhere.values()];
    this.#elsewhere.clear();
    if (this.#scope.live) for (const draft of drafts) this.fromPage(draft);
  }

  /** Answers to what is selected, or lets the user pick a passage, or a reply at the prompt to change it. */
  async reply(): Promise<void> {
    if (this.#choosing?.active) {
      const reply = this.#choosing.reply();
      if (reply) this.#write(reply, { passage: reply.passages[0] }, this.#column);
      return;
    }
    const { place } = this.#passages;
    const selected = this.#passages.take();
    if (selected) {
      this.#write({ passages: [selected], comment: "" }, { passage: selected, place }, this.#column);
      return;
    }
    const { waiting } = this.#host;
    const here = waiting.atCursor()?.id;
    const picked = await this.#pick(
      "Reply to",
      waiting.list().toSorted((one, other) => Number(other.id === here) - Number(one.id === here)),
    );
    if (picked) this.#write(picked);
  }

  /** Asks about it in a side conversation; in one, takes it back to the chat it is from. */
  async aside(): Promise<void> {
    if (this.#choosing?.active) {
      const reply = this.#choosing.reply();
      if (!reply) return;
      if (this.asides.isAside) return this.asides.handBack(reply.passages);
      if (await this.asides.open(reply)) this.#choosing.saved(reply);
      return;
    }
    const selected = this.#passages.take();
    if (this.asides.isAside) return this.asides.handBack(selected ? [selected] : undefined);
    const reply: Reply | undefined = selected
      ? { passages: [selected], comment: "" }
      : await this.#pick("Ask aside about");
    if (reply) await this.asides.open(reply);
  }

  /** Asks aside with a comment from the viewer. Where that cannot be, the comment is at the prompt, and not lost. */
  async askAside(reply: Reply): Promise<void> {
    if (!(await this.asides.open(reply)) && reply.comment) this.fromPage(reply);
  }

  /** Goes to where a passage stands: in the page or document it is from, or in the chat. */
  show({ source: { anchor, path }, text }: Passage): void {
    if (path || pictureRegion(anchor)) this.#host.open(path, { text, ...(anchor === undefined ? {} : { anchor }) });
    else if (anchor === undefined || !this.#passages.show(anchor)) {
      const why = anchor === undefined ? "Where it stands was not noted" : "It has changed or is no longer in the chat";
      this.#scope.notify(`${why}: “${gistOf(text)}”`);
    }
  }

  /** A fork cannot keep a page that was only made after the fork point. A file opened by hand stays open. */
  canFork(entryId: string): boolean {
    if (!this.#elsewhere.size) return true;
    const { sessionManager } = this.#scope.ctx;
    const missing = new Set(this.#elsewhere.keys());
    for (const entry of sessionManager.getBranch(entryId)) {
      const page = artifactIn(entry);
      if (page) missing.delete(page.path);
    }
    if (!missing.size) return true;
    for (const entry of sessionManager.getBranch()) {
      const page = artifactIn(entry);
      if (page && missing.has(page.path)) {
        this.#scope.notify("Save or discard the comment first. This fork would close its artifact.", "warning");
        return false;
      }
    }
    return true;
  }

  /** A reload or fork hands the live viewer and its drafts to the next session. Only rescue what will close. */
  sessionEnds(keepViewer = false): void {
    const { unsaved } = this.#box;
    const drafts = [...(unsaved ? [unsaved] : []), ...(keepViewer ? [] : this.#elsewhere.values())];
    this.#elsewhere.clear();
    for (const draft of drafts) if (!this.#save(draft).kept) this.#notKept(draft.comment);
    this.#box.close();
  }

  dispose(): void {
    for (const unlisten of this.#unlisten) unlisten();
    this.#mailbox.dispose();
    this.#box.dispose();
    this.#marks.dispose();
    this.#choosing?.dispose();
    this.#bar.dispose();
    this.#passages.dispose();
  }

  /** Opens the box for a comment: beside its passage in the chat, or else above the prompt. */
  #write(draft: Draft, beside?: Beside, column = 0): void {
    if (this.#box.open(draft, column)) this.#beside = beside;
  }

  #save({ comment, id, passages }: Draft): { kept: boolean; notice: string } {
    if (Buffer.byteLength(comment) > MAX_COMMENT_BYTES) return { kept: false, notice: "Too long: 128 KiB at most" };
    const reply = { passages, comment };
    try {
      if (this.#host.waiting.save(reply, id)) return { kept: true, notice: "At your prompt" };
      this.#mailbox.send(this.#scope.ctx.sessionManager.getSessionId(), reply);
      this.#mailbox.listen();
      return { kept: true, notice: "Waiting—finish or clear the command at your prompt" };
    } catch (error) {
      this.#scope.notify(plainText(errorMessage(error)), "warning");
      return { kept: false, notice: "It could not be saved" };
    }
  }

  #notKept(comment: string): void {
    this.#scope.notify(`Your comment could not be kept: ${plainText(comment)}`, "warning");
  }

  get #place(): ChatPlace | undefined {
    const { passage, place } = this.#beside ?? {};
    const found = (passage && this.#marks.place((mark) => mark.passage === passage)) ?? place;
    if (found) return found;
    const area = chatArea(this.#scope.surface.screen as DrawnScreen);
    // The prompt is what stands below the chat.
    return area && placeIn(area, area.rect.height, area.rect.height);
  }

  /** The passages of all replies at the prompt, and of the one that is being written, wherever they stand in the chat. */
  #marked(layout: Layout): ReplyMark[] {
    if (!this.#scope.enabled) return [];
    // Once this frame is what the screen shows.
    queueMicrotask(() => this.#passages.follow());
    const waiting: readonly Draft[] = this.#host.waiting.list();
    const { draft } = this.#box;
    const isNew = draft && !waiting.some(({ passages }) => passages === draft.passages);
    const drafts = isNew ? [...waiting, { ...draft, id: undefined }] : waiting;
    const marked: ReplyMark[] = drafts.flatMap((draft) =>
      draft.passages.flatMap((passage) => {
        const { anchor, kind } = passage.source;
        const found = kind === "answer" && anchor !== undefined && this.#passages.find(anchor, layout);
        const label = draft.id === undefined ? "" : ` #${draft.id} `;
        return found ? [{ spans: found.spans, label, draft, passage }] : [];
      }),
    );
    return this.#choosing?.active ? [...marked, ...this.#choosing.marks(layout)] : marked;
  }

  async #pick(title: string, replies: readonly WaitingReply[] = []): Promise<Reply | undefined> {
    const { ctx } = this.#scope;
    const said = ctx.isIdle() ? "" : answerText(this.#answer?.content ?? []);
    const answer = { text: said || lastAnswer(ctx), complete: !said || this.#answer?.complete === true };
    const { pickReply } = await import("./pick.ts");
    const picked = await pickReply(this.#scope, title, answer, replies);
    return this.#scope.live ? picked : undefined;
  }
}
