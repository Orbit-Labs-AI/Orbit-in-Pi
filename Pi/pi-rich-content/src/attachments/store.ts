import { readFileSync, statSync } from "node:fs";
import { displayName } from "../files/names.ts";
import { fileType, namedType, readHead } from "../files/types.ts";
import { replyHead, type Reply } from "../kit/prompt.ts";
import { chipsIn, chipText, referenceLine, renumber, uniqueChips, type Chip } from "../messages/chips.ts";
import { detectImageMime } from "../pictures/assets.ts";
import {
  isFile,
  isImage,
  isReply,
  type Attachment,
  type FileAttachment,
  type ImageAttachment,
  type ImageDimensions,
  type ReplyAttachment,
} from "./attachment.ts";
import { pastedPaths, takesChips } from "./paste.ts";

const MAX_ITEMS = 32;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;

interface AttachmentStoreOptions {
  idle?(): boolean;
  dimensions?(base64: string, mime: string): ImageDimensions | undefined;
  maxBytes(): number;
  lastNumber?(): number;
  /** Other files than images become chips too. */
  files(): boolean;
  compress?(item: ImageAttachment): Promise<void> | undefined;
}

interface PasteTarget {
  readonly cwd: string;
  readonly draft: string;
  readonly before?: string;
  readonly after?: string;
}

export interface Kept {
  readonly item: Attachment;
  /** The text it was submitted with, until that reaches the chat: Pi may hold prompts in a queue. */
  sent?: string;
}

/** Whether a message brought an attachment to the model. */
function isInside(item: Attachment, text: string, images: readonly string[]): boolean {
  if (isImage(item)) return images.includes(item.base64);
  return text.includes(isReply(item) ? replyHead(item.id, item) : referenceLine(item));
}

/**
 * What the chips of the draft and of queued prompts stand for. The bytes of a picture are read when it is pasted, so a
 * screenshot deleted before sending is still attached; other files stay where they are and are named by their path.
 */
export class AttachmentStore {
  readonly #options: AttachmentStoreOptions;
  readonly #kept = new Map<number, Kept>();

  constructor(options: AttachmentStoreOptions, draft: readonly Kept[] = []) {
    this.#options = options;
    for (const kept of draft) {
      const item = { ...kept.item };
      this.#kept.set(item.id, { ...kept, item });
      if (isImage(item) && item.pending) this.#compress(item);
    }
  }

  snapshot(): readonly Kept[] {
    return [...this.#kept.values()];
  }

  stats(): { images: number; files: number; bytes: number } {
    const files = this.#items.filter(isFile);
    const images = files.filter(isImage).length;
    return { images, files: files.length - images, bytes: this.#bytes };
  }

  get idle(): boolean {
    return this.#options.idle?.() ?? false;
  }

  readonly knows = ({ kind, id }: Chip): boolean => this.#kept.get(id)?.item.kind === kind;

  active(text: string): Attachment[] {
    if (!this.#kept.size) return [];
    return uniqueChips(text).flatMap((chip) => (this.knows(chip) ? (this.#kept.get(chip.id)?.item ?? []) : []));
  }

  /** Puts chips in place of the paths in a pasted text; undefined leaves the paste as it is. */
  paste(pasted: string, { after = "", before = "", cwd, draft }: PasteTarget): string | undefined {
    const paths = takesChips(draft) ? pastedPaths(pasted, cwd) : undefined;
    if (!paths) return undefined;
    let text = draft;
    const parts = paths.map(({ raw, path }) => {
      const item = this.#attach(path, text);
      if (!item) return raw;
      const chip = chipText(item);
      text += ` ${chip}`;
      return chip;
    });
    if (text === draft) return undefined;
    return `${/\S$/.test(before) ? " " : ""}${parts.join(" ")}${/^\s/.test(after) ? "" : " "}`;
  }

  addImage(path: string, draft: string, mentioned = false): ImageAttachment | undefined {
    const item = this.#read(path);
    return item && isImage(item) ? this.#add({ ...item, mentioned: mentioned || undefined }, draft) : undefined;
  }

  addReply({ passages, comment }: Reply, draft: string): ReplyAttachment {
    return this.#add({ id: 0, kind: "reply", passages, comment }, draft);
  }

  change(id: number, comment: string): void {
    const kept = this.#kept.get(id);
    if (kept && isReply(kept.item)) this.#kept.set(id, { item: { ...kept.item, comment } });
  }

  describe(path: string, id: number): ImageAttachment | FileAttachment | undefined {
    const item = this.#read(path);
    return item && { ...item, id, ...(isImage(item) ? { mentioned: true } : {}) };
  }

  /** A recalled file is a new attachment. A missing chip must not take a draft or queued attachment with it. */
  restore(items: readonly Attachment[], text: string): { text: string; items: Attachment[] } {
    const chips = uniqueChips(text);
    const present = new Map(items.map((item) => [chipText(item), item]));
    const taken = new Set(this.#kept.keys());
    for (const chip of chips) if (chip.kind === "reply" || !present.has(chipText(chip))) taken.add(chip.id);
    const numbers = new Map<string, Chip>();
    const restored: Attachment[] = [];
    let next = Math.max(this.#options.lastNumber?.() ?? 0, ...this.#kept.keys()) + 1;
    for (const chip of chips) {
      const item = present.get(chipText(chip));
      let { id } = chip;
      if ((item && isFile(item)) || this.#kept.has(id)) {
        while (taken.has(next)) next++;
        id = next++;
      }
      taken.add(id);
      numbers.set(chipText(chip), { kind: chip.kind, id });
    }
    for (const [label, { id }] of numbers) {
      const item = present.get(label);
      if (!item) continue;
      const copy = isReply(item) ? { ...item, id, comment: renumber(item.comment, numbers) } : { ...item, id };
      this.#kept.set(id, { item: copy });
      // Its compression still runs and changes only the queued prompt's picture.
      if (isImage(copy) && copy.pending) this.#compress(copy);
      restored.push(copy);
    }
    const shown = renumber(text, numbers);
    this.#evict(shown);
    return { text: shown, items: restored };
  }

  /** These go out with a text, and stay until it is in the chat. */
  submit(items: readonly Attachment[], text: string, prepared?: ReadonlyMap<number, Reply>): void {
    for (const item of items) {
      const kept = this.#kept.get(item.id);
      if (kept?.item !== item) continue;
      const sentReply = isReply(item) && prepared?.get(item.id);
      if (sentReply && sentReply !== item)
        this.#kept.set(item.id, { item: { kind: "reply", id: item.id, ...sentReply }, sent: text });
      else kept.sent = text;
    }
  }

  translated(original: string, translated: string): void {
    for (const kept of this.#kept.values()) if (kept.sent === original) kept.sent = translated;
  }

  /** Pi put queued prompts back into the editor: their attachments belong to a draft again. Returns what was sent. */
  takeBack(items: readonly Attachment[]): string[] {
    const back = [...this.#kept.values()].filter(({ item }) => items.includes(item));
    const texts = new Set(back.flatMap(({ sent }) => sent ?? []));
    for (const kept of back) delete kept.sent;
    return [...texts];
  }

  /**
   * Drops what no text names any more. To be called when a prompt is submitted: until then, undo can bring a deleted
   * chip back. What waits in Pi's queue stays.
   */
  prune(...texts: readonly string[]): void {
    const named = new Set(texts.flatMap((text) => this.active(text)));
    const idle = this.idle;
    for (const [id, { item, sent }] of this.#kept) if ((!sent || idle) && !named.has(item)) this.#kept.delete(id);
  }

  /** A message reached the chat, and what came with it goes. */
  delivered(text: string, images: readonly string[]) {
    const replies = new Map<number, Pick<Reply, "passages">>();
    let hints = 0;
    for (const item of this.active(text)) {
      const kept = this.#kept.get(item.id);
      if (!kept?.sent || !(isInside(item, text, images) || kept.sent.trim() === text.trim())) continue;
      if (isReply(item)) {
        replies.set(item.id, { passages: item.passages });
        if (text.length > kept.sent.length && text.startsWith(kept.sent)) hints = text.length - kept.sent.length;
      }
      this.#kept.delete(item.id);
    }
    return replies.size ? { replies, ...(hints ? { hints } : {}) } : undefined;
  }

  remove(items: readonly Attachment[]): void {
    for (const item of items) if (this.#kept.get(item.id)?.item === item) this.#kept.delete(item.id);
  }

  clear(): void {
    this.#kept.clear();
  }

  get #items(): Attachment[] {
    return [...this.#kept.values()].map(({ item }) => item);
  }

  get #bytes(): number {
    return this.#items.reduce((sum, item) => sum + (isImage(item) ? item.sizeBytes : 0), 0);
  }

  #attach(path: string, draft: string): Attachment | undefined {
    const image = this.addImage(path, draft);
    // A picture that failed the size or format check stays a path instead of becoming a file chip.
    if (image || !this.#options.files() || namedType(path)?.kind === "image") return image;
    const item = this.#read(path);
    return item && this.#add(item, draft);
  }

  /** The number is given when it is added. */
  #read(path: string): ImageAttachment | FileAttachment | undefined {
    const type = fileType(path);
    if (!type) return undefined;
    const base = { id: 0, path, name: displayName(path) };
    if (type.kind === "folder") return { ...base, kind: "folder", sizeBytes: 0 };
    try {
      const sizeBytes = statSync(path).size;
      const limit = Math.max(1, this.#options.maxBytes());
      const head = sizeBytes > 0 && sizeBytes <= limit ? readHead(path, 16) : undefined;
      if (!head || !detectImageMime(head))
        return { ...base, kind: type.kind === "image" ? "file" : type.kind, sizeBytes };
      const bytes = readFileSync(path);
      const mimeType = `image/${detectImageMime(bytes) ?? "png"}` as const;
      const base64 = bytes.toString("base64");
      const dimensions = this.#options.dimensions?.(base64, mimeType);
      return { ...base, kind: "image", sizeBytes: bytes.length, mimeType, base64, dimensions };
    } catch {
      return undefined;
    }
  }

  #add<T extends Attachment>(item: T, draft: string): T {
    // If Pi refused the preceding prompt after our input hook it will never send message_start.
    if (this.idle) {
      const active = new Set(this.active(draft));
      for (const [id, kept] of this.#kept) if (kept.sent && !active.has(kept.item)) this.#kept.delete(id);
    }
    const added = { ...item, id: this.#freeNumber(draft, isReply(item)) };
    this.#kept.set(added.id, { item: added });
    this.#evict(`${draft} ${chipText(added)}`);
    if (isImage(added)) this.#compress(added);
    return added;
  }

  /** Undo and queued prompts still own their numbers. Replies are local to a prompt. */
  #freeNumber(draft: string, reply: boolean): number {
    const written = new Set(chipsIn(draft).map(({ id }) => id));
    let id = Math.max(reply ? 0 : (this.#options.lastNumber?.() ?? 0), ...this.#kept.keys()) + 1;
    while (written.has(id)) id++;
    return id;
  }

  #compress(item: ImageAttachment): void {
    item.pending = this.#options.compress?.(item)?.finally(() => {
      item.pending = undefined;
    });
  }

  /** Over the limits the oldest go, but none the text names and none that waits to be sent. */
  #evict(text: string): void {
    const named = new Set(chipsIn(text).map(({ id }) => id));
    for (const [id, { sent }] of this.#kept) {
      if (this.#kept.size <= MAX_ITEMS && this.#bytes <= MAX_TOTAL_BYTES) return;
      if (!named.has(id) && sent === undefined) this.#kept.delete(id);
    }
  }
}
