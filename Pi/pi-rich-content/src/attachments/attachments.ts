import { setTimeout as delay } from "node:timers/promises";
import type { ExtensionContext, InputEvent, InputEventResult } from "@earendil-works/pi-coding-agent";
import { getImageDimensions } from "@earendil-works/pi-tui";
import { Disposal } from "../host/disposal.ts";
import type { SessionScope } from "../host/scope.ts";
import { chipText, referenceLine, withoutReferences } from "../messages/chips.ts";
import { imagesOf, textOf, type Content } from "../messages/content.ts";
import { isImage, type Attachment, type ImageAttachment } from "./attachment.ts";
import { ChipLinks, type ChipGroup, type OpenItems } from "./chip-links.ts";
import { ImageCompressor } from "./compression.ts";
import { DraftBar } from "./draft-bar.ts";
import { itemOf, targetOf, type AttachmentItem } from "./items.ts";
import { PngCache } from "./png-cache.ts";
import { EditorChips } from "./prompt-editor.ts";
import { PromptRecall } from "./recall.ts";
import { sentPrompts } from "./sent.ts";
import { AttachmentStore } from "./store.ts";
import { attachmentsOf, itemsOf, SentChips } from "./transcript.ts";
import type { WorkingCopies } from "./working-copies.ts";

/** A send waits this long at most for compression, then sends the pasted bytes. */
const COMPRESSION_WAIT_MS = 15_000;

interface AttachmentsOptions {
  readonly copies: Pick<WorkingCopies, "note">;
  readonly open: OpenItems;
  readonly compressionWaitMs?: number;
}

/**
 * Attachments of one session. Pasted files become chips such as `[Image #1]` or `[PDF #2]`; on submit, pictures go with
 * their bytes and files with their paths. The files stay where they are.
 */
export class Attachments {
  readonly widget: DraftBar;
  readonly #scope: SessionScope;
  readonly #options: AttachmentsOptions;
  readonly #undo = new Disposal();
  readonly #store: AttachmentStore;
  readonly #links: ChipLinks;
  readonly #pngs = new PngCache();
  readonly #recall: PromptRecall;
  readonly #editor: EditorChips;
  readonly #sent: SentChips;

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
    const store = new AttachmentStore(
      {
        dimensions: (data, mimeType) => getImageDimensions(data, mimeType) ?? undefined,
        maxBytes: () => settings.get("attachments.maxMB") * 1024 * 1024,
        files: () => settings.get("attachments.files"),
        compress: (item) => compressor.compress(item),
      },
      draft && draft.session === scope.ctx.sessionManager.getSessionId() ? draft.entries : [],
    );
    this.#store = store;
    this.#links = new ChipLinks(scope, options.open);
    this.#recall = new PromptRecall(scope, store, changed);
    this.widget = new DraftBar({ scope, pngs: this.#pngs, draft: () => this.#draft(scope.ctx.ui.getEditorText()) });
    this.#editor = new EditorChips({
      scope,
      store,
      recall: this.#recall,
      linked: (text, rows) => this.#draft(text).group.rows(rows),
      changed,
    });
    this.#undo.add(() => this.#editor.dispose());
    this.#sent = new SentChips({ scope, links: this.#links, pngs: this.#pngs });
    this.#undo.add(() => this.#sent.dispose());
    this.#undo.add(() => {
      this.widget.dispose();
      compressor.dispose();
      for (const part of [store, this.#pngs, this.#links]) part.clear();
    });
  }

  stats(): { images: number; files: number; bytes: number; problem?: string } {
    const stats = this.#store.stats();
    return this.#editor.ready ? stats : { ...stats, problem: "another extension owns the editor, or Pi changed it" };
  }

  /** The draft's attachments, or else those of the latest message that has any. */
  items(): AttachmentItem[] {
    const { ui, sessionManager } = this.#scope.ctx;
    const draft = this.#store.active(ui.getEditorText()).map(itemOf);
    if (draft.length) return draft;
    for (const entry of sessionManager.getBranch().toReversed()) {
      if (entry.type !== "message" || entry.message.role !== "user") continue;
      const { content } = entry.message;
      const items = itemsOf(attachmentsOf(textOf(content), imagesOf(content)));
      if (items.length) return items;
    }
    return [];
  }

  /** A click on the address of a chip; false for any other address. */
  openLink(url: string, outside: boolean): boolean {
    return this.#links.open(url, outside);
  }

  async input(
    { images: given, source, text }: InputEvent,
    ctx: ExtensionContext,
  ): Promise<InputEventResult | undefined> {
    // Only what the user submits from the editor holding the chips; an extension's or RPC client's text is theirs.
    if (source !== "interactive") return undefined;
    const items = this.#store.active(text);
    if (!items.length) return undefined;
    await this.#compressed(items);
    if (!this.#scope.live) return { action: "handled" };
    const pictures = items.filter(isImage);
    const vision = !ctx.model || ctx.model.input.includes("image");
    const sendBytes = vision && this.#scope.settings.get("attachments.sendImages");
    if (pictures.length && !vision)
      this.#scope.notify("This model does not accept images; the local file paths were sent instead.", "warning");
    if (!sendBytes) this.#sayNameless(pictures);
    const named = items.filter((item) => item.path && (!isImage(item) || item.mentioned || !sendBytes));
    // Prompts Pi put back from its queue hold the lines of the first time, each below its own text.
    const body = withoutReferences(text, items);
    const note = this.#options.copies.note(named);
    const added = [...named.map(referenceLine), ...(note ? [note] : [])];
    const sent = named.length ? `${body}\n\n${added.join("\n")}` : body;
    this.#store.submit(items, sent);
    sentPrompts().add({ body: body.trim(), text: sent.trim(), items: items.map((item) => ({ ...item })) });
    const blocks = sendBytes
      ? pictures.map(({ base64, mimeType }) => ({ type: "image" as const, data: base64, mimeType }))
      : [];
    const images = blocks.length ? [...(given ?? []), ...blocks] : given;
    return { action: "transform", text: sent, ...(images ? { images } : {}) };
  }

  messageStart({ content, role }: { role: string; content?: unknown }): void {
    if (role !== "user") return;
    // SAFETY: a user message has text or blocks as its content.
    const said = content as Content;
    const pictures = imagesOf(said);
    const text = textOf(said);
    if (pictures.length) sentPrompts().remember(text, pictures);
    this.#store.delivered(
      text,
      pictures.map(({ data }) => data),
    );
    this.#sent.messageStart(said);
  }

  goingBack(entryId: string): void {
    this.#recall.goingBack(entryId);
  }

  sessionEnds(reload = false): void {
    if (reload) {
      const session = this.#scope.ctx.sessionManager.getSessionId();
      sentPrompts().draft = { session, entries: this.#store.snapshot() };
    } else this.#recall.sessionEnds();
  }

  clear(): void {
    this.#store.clear();
    sentPrompts().clear();
    this.#scope.requestRender();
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
    return { items, group: this.#links.group("draft").set(items.map(targetOf), () => items.map(itemOf)) };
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
