import { setTimeout as delay } from "node:timers/promises";
import type { ExtensionContext, InputEvent, InputEventResult } from "@earendil-works/pi-coding-agent";
import { Disposal } from "../host/disposal.ts";
import type { SessionScope } from "../host/scope.ts";
import { unfold, withReplies, type PromptRun, type Reply, type Passage } from "../kit/prompt.ts";
import { chipText, referenceLine, withoutReferences } from "../messages/chips.ts";
import { imagesOf, textOf, type Content } from "../messages/content.ts";
import { imageSize } from "../pictures/fit-picture.ts";
import { saidIn } from "../replies/chat-passages.ts";
import { REPLIED, saved } from "../replies/replied.ts";
import { WaitingReplies } from "../replies/reply.ts";
import {
  isFile,
  isImage,
  isReply,
  repliesOf,
  type Attachment,
  type ImageAttachment,
  type ReplyAttachment,
} from "./attachment.ts";
import { ChipLinks, type ChipActions, type ChipGroup } from "./chip-links.ts";
import { ImageCompressor } from "./compression.ts";
import { DraftBar } from "./draft-bar.ts";
import { itemOf, targetOf, type AttachmentItem } from "./items.ts";
import { takesChips } from "./paste.ts";
import { PngCache } from "./png-cache.ts";
import { EditorChips } from "./prompt-editor.ts";
import { PromptRecall } from "./recall.ts";
import { sentPrompts, skillInvocation, type SentPrompt } from "./sent.ts";
import { AttachmentStore } from "./store.ts";
import { SentChips } from "./transcript.ts";
import type { WorkingCopies } from "./working-copies.ts";

/** A send waits this long at most for compression, then sends the pasted bytes. */
const COMPRESSION_WAIT_MS = 15_000;

function named([first, ...more]: Reply["passages"], change: (passage: Passage) => Passage): Reply["passages"] {
  return [change(first), ...more.map(change)];
}

interface AttachmentsOptions extends Omit<ChipActions, "edit"> {
  readonly copies: Pick<WorkingCopies, "note">;
  /** What the model is told with this prompt, whatever is attached to it. */
  note?(): string | undefined;
  /** The prompt held a command, and can take passages again. */
  free?(): void;
  readonly compressionWaitMs?: number;
}

/**
 * Attachments of one session. Pasted files become chips such as `[Image #1]` or `[PDF #2]`, and passages the user answers
 * to `[Reply #3]`; on submit, pictures go with their bytes, files with their paths and passages as quotations. The files
 * stay where they are.
 */
export class Attachments {
  readonly widget: DraftBar;
  readonly waiting: WaitingReplies;
  readonly #scope: SessionScope;
  readonly #options: AttachmentsOptions;
  readonly #undo = new Disposal();
  readonly #store: AttachmentStore;
  readonly #links: ChipLinks;
  readonly #pngs = new PngCache();
  readonly #recall: PromptRecall;
  readonly #editor: EditorChips;
  readonly #sent: SentChips;
  #waiting: readonly ReplyAttachment[] = [];
  #free = true;
  #preparing = 0;

  constructor(scope: SessionScope, options: AttachmentsOptions) {
    this.#scope = scope;
    this.#options = options;
    const { settings } = scope;
    const changed = (): void => scope.requestRender();
    const compressor = new ImageCompressor({
      preset: () => settings.get("attachments.compress"),
      changed: (item) => {
        this.widget.forget(item);
        changed();
      },
    });
    const prompts = sentPrompts();
    const { draft } = prompts;
    prompts.draft = undefined;
    this.#links = new ChipLinks(scope, { ...options, edit: (id) => this.waiting.open(id) });
    this.#sent = new SentChips({ scope, links: this.#links, pngs: this.#pngs });
    this.#undo.add(() => this.#sent.dispose());
    const store = new AttachmentStore(
      {
        idle: () => !this.#preparing && scope.ctx.isIdle() && !scope.ctx.hasPendingMessages?.(),
        dimensions: imageSize,
        lastNumber: () => this.#sent.lastNumber,
        maxBytes: () => settings.get("attachments.maxMB") * 1024 * 1024,
        files: () => settings.get("attachments.files"),
        compress: (item) => compressor.compress(item),
      },
      draft?.entries.map((kept) => {
        if (draft.session === scope.ctx.sessionManager.getSessionId() || !isReply(kept.item)) return kept;
        const { item } = kept;
        const passages = named(item.passages, (passage) => {
          const { kind, title } = passage.source;
          if (kind !== "answer" || !/^(?:your answer|an earlier answer of yours|my message)/.test(title))
            return passage;
          return {
            text: passage.text,
            source: {
              kind,
              title: title === "my message" ? "my message in another chat" : "an answer in another chat",
            },
          };
        });
        return { item: { ...item, passages } };
      }),
    );
    this.#store = store;
    this.#recall = new PromptRecall(scope, store, changed);
    this.waiting = new WaitingReplies({
      list: () => store.active(scope.ctx.ui.getEditorText()).filter(isReply),
      atCursor: () => this.#editor.atCursor("reply"),
      add: (reply) => this.#add(reply),
      change: (id, comment) => {
        store.change(id, comment);
        this.#editor.edited();
      },
      remove: (id) => this.#editor.remove(id),
    });
    this.widget = new DraftBar({
      scope,
      pngs: this.#pngs,
      draft: () => this.#draft(scope.ctx.ui.getEditorText()),
      atCursor: () => this.#editor.atCursor(),
    });
    this.#editor = new EditorChips({
      scope,
      store,
      recall: this.#recall,
      linked: (text, rows) => this.#draft(text).group.rows(rows),
      changed,
    });
    this.#undo.add(() => this.#editor.dispose());
    this.#undo.add(() => {
      this.waiting.dispose();
      this.widget.dispose();
      compressor.dispose();
      for (const part of [store, this.#pngs, this.#links]) part.clear();
    });
  }

  stats(): { images: number; files: number; bytes: number; problem?: string } {
    const stats = this.#store.stats();
    return this.#editor.ready ? stats : { ...stats, problem: "another extension owns the editor, or Pi changed it" };
  }

  draftItems(): AttachmentItem[] {
    return this.#store.active(this.#scope.ctx.ui.getEditorText()).filter(isFile).map(itemOf);
  }

  items(): AttachmentItem[] {
    const draft = this.draftItems();
    return draft.length ? draft : this.#sent.latest();
  }

  #add(reply: Reply): boolean {
    const { ctx } = this.#scope;
    const draft = ctx.ui.getEditorText();
    if (!takesChips(draft)) return false;
    this.#editor.addChip(chipText(this.#store.addReply(reply, draft)));
    this.#scope.requestRender();
    return true;
  }

  /** A click on the address of a chip; false for any other address. */
  openLink(url: string, outside: boolean): boolean {
    return this.#links.open(url, outside);
  }

  async input(
    { images: given, source, text }: InputEvent,
    ctx: ExtensionContext,
    run?: PromptRun,
  ): Promise<InputEventResult | undefined> {
    // Only what the user submits from the editor holding the chips; an extension's or RPC client's text is theirs.
    if (source !== "interactive") return undefined;
    const items = this.#store.active(text);
    const remark = this.#options.note?.();
    let prompt: SentPrompt | undefined;
    if (run) {
      this.#preparing++;
      run.finished = (answer) => {
        this.#preparing--;
        if (!prompt || !this.#scope.live) return;
        if (answer?.action === "transform") {
          prompt.submitted = answer.text;
          this.#store.translated(prompt.text, answer.text);
          if ("languageInstruction" in answer && typeof answer.languageInstruction === "string")
            prompt.instruction = answer.languageInstruction;
        }
        if (answer?.action === "handled") this.#store.takeBack(this.#store.active(prompt.body));
      };
    }
    if (!items.length && !remark) return undefined;
    this.#store.submit(items, text);
    await this.#compressed(items);
    if (!this.#scope.live) return { action: "handled" };
    const files = items.filter(isFile);
    const pictures = items.filter(isImage);
    const replies = repliesOf(items);
    const vision = !ctx.model || ctx.model.input.includes("image");
    const sendBytes = vision && this.#scope.settings.get("attachments.sendImages");
    if (pictures.length && !vision)
      this.#scope.notify("This model does not accept images; the local file paths were sent instead.", "warning");
    if (!sendBytes) this.#sayNameless(pictures);
    const named = files.filter((item) => item.path && (!isImage(item) || item.mentioned || !sendBytes));
    // Prompts Pi put back from its queue hold the lines of the first time, each below its own text.
    const body = withoutReferences(text, files);
    const history = replies.size ? withReplies(body, replies) : body;
    const prepared = replies.size ? this.#atSend(replies) : replies;
    const said = prepared === replies ? history : withReplies(body, prepared);
    const note = this.#options.copies.note(named);
    const added = [...named.map(referenceLine), ...(note ? [note] : []), ...(remark ? [remark] : [])];
    const sent = added.length ? `${said}\n\n${added.join("\n")}` : said;
    this.#store.submit(items, sent, prepared);
    prompt = {
      body: body.trim(),
      text: sent.trim(),
      history: history.trim(),
      typed: replies.size ? unfold(sent).typed : body.trim(),
      items: items.map((item) => ({ ...item })),
    };
    sentPrompts().add(prompt);
    const blocks = sendBytes
      ? pictures.map(({ base64, mimeType }) => ({ type: "image" as const, data: base64, mimeType }))
      : [];
    const images = blocks.length ? [...(given ?? []), ...blocks] : given;
    return { action: "transform", text: sent, ...(images ? { images } : {}) };
  }

  #atSend(replies: Map<number, Reply>): Map<number, Reply> {
    const anchored = ({ source }: Passage) =>
      source.kind === "answer" && source.title === "your answer" && !!source.anchor;
    if (![...replies.values()].some((reply) => reply.passages.some(anchored))) return replies;
    const branch = this.#scope.ctx.sessionManager.getBranch();
    const last = branch.findLast((entry) => entry.type === "message" && entry.message.role === "user");
    if (last?.type !== "message") return replies;
    let renamed: Map<number, Reply> | undefined;
    for (const [id, reply] of replies) {
      const passages = named(reply.passages, (passage) => {
        const { source } = passage;
        if (!anchored(passage) || saidIn(passage) >= last.message.timestamp) return passage;
        return { ...passage, source: { ...source, title: "an earlier answer of yours" } };
      });
      if (passages.some((part, i) => reply.passages[i] !== part))
        (renamed ??= new Map(replies)).set(id, { ...reply, passages });
    }
    return renamed ?? replies;
  }

  messageStart({ content, role }: { role: string; content?: unknown }): void {
    if (role !== "user") return;
    // SAFETY: a user message has text or blocks as its content.
    const said = content as Content;
    const pictures = imagesOf(said);
    const text = skillInvocation(textOf(said));
    if (pictures.length) sentPrompts().remember(text, pictures);
    const replied = this.#store.delivered(
      text,
      pictures.map(({ data }) => data),
    );
    // Pi puts the message into the session right behind this.
    if (replied) this.#scope.note(REPLIED, saved(replied));
    this.#sent.messageStart(said, replied);
  }

  goingBack(entryId: string): void {
    this.#recall.goingBack(entryId);
  }

  sessionEnds(reload = false): void {
    const { ctx } = this.#scope;
    const named = new Set(this.#store.active(ctx.ui.getEditorText()));
    const entries = this.#store.snapshot().filter(({ item, sent }) => reload || (!sent && named.has(item)));
    sentPrompts().draft = { session: ctx.sessionManager.getSessionId(), entries };
    if (!reload) this.#recall.sessionEnds();
  }

  clear(): void {
    this.#store.clear();
    sentPrompts().clear();
    this.#scope.requestRender();
  }

  /** Shows or hides the chips below the messages that are in the chat already. */
  redrawSent(): void {
    this.#sent.refresh();
  }

  /** Converts every picture anew, also those that were too many and showed as text. */
  resetPictures(): void {
    this.#pngs.clear();
    this.#sent.refresh();
  }

  dispose(): Promise<void> {
    return this.#undo.run();
  }

  #draft(text: string): { items: Attachment[]; group: ChipGroup } {
    const items = this.#store.active(text);
    const group = this.#links.group("draft").set(items.map(targetOf), () => items.filter(isFile).map(itemOf));
    this.#await(items.filter(isReply));
    const free = takesChips(text);
    // Found out while Pi draws.
    if (free && !this.#free) queueMicrotask(() => this.#options.free?.());
    this.#free = free;
    return { items, group };
  }

  #await(replies: readonly ReplyAttachment[]): void {
    const known = this.#waiting;
    if (replies.length === known.length && replies.every((reply, index) => reply === known[index])) return;
    this.#waiting = replies;
    // Found out while Pi draws.
    queueMicrotask(() => {
      if (this.#scope.live && this.#waiting === replies) this.waiting.changed();
    });
  }

  async #compressed(items: readonly Attachment[]): Promise<void> {
    const pending = items.flatMap((item) => (isImage(item) && item.pending ? [item.pending] : []));
    if (!pending.length) return;
    const timer = new AbortController();
    const signal = AbortSignal.any([timer.signal, this.#scope.signal]);
    const limit = delay(this.#options.compressionWaitMs ?? COMPRESSION_WAIT_MS, undefined, { signal }).catch(
      () => undefined,
    );
    await Promise.race([Promise.allSettled(pending), limit]).finally(() => timer.abort());
  }

  /** A picture out of an earlier message may have no file on this machine to name. */
  #sayNameless(pictures: readonly ImageAttachment[]): void {
    const nameless = pictures.filter(({ path }) => !path).map(chipText);
    if (!nameless.length) return;
    const why = nameless.length > 1 ? "these pictures have" : "this picture has";
    this.#scope.notify(`${nameless.join(", ")} cannot be sent as a path: ${why} no file here.`, "warning");
  }
}
