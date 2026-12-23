import { readFileSync, statSync } from "node:fs";
import { displayName } from "../files/names.ts";
import { fileType, namedType, readHead } from "../files/types.ts";
import { chipsIn, chipText, referenceLine, renumber, uniqueChips, type Chip } from "../messages/chips.ts";
import { detectImageMime } from "../pictures/assets.ts";
import { isImage, type Attachment, type ImageAttachment, type ImageDimensions } from "./attachment.ts";
import { pastedPaths, takesChips } from "./paste.ts";

const MAX_ITEMS = 32;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;

interface AttachmentStoreOptions {
  dimensions?(base64: string, mime: string): ImageDimensions | undefined;
  maxBytes(): number;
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
    const items = this.#items;
    const images = items.filter(isImage).length;
    return { images, files: items.length - images, bytes: this.#bytes };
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

  describe(path: string, id: number): Attachment | undefined {
    const item = this.#read(path);
    return item && { ...item, id, ...(isImage(item) ? { mentioned: true } : {}) };
  }

  /**
   * Takes the attachments of an earlier prompt back and returns its text. A chip keeps its number unless another
   * attachment has it, such as the unsent draft's or a queued prompt's. Then it gets a free one, also when its own
   * attachment is gone: it would send the other one otherwise.
   */
  restore(items: readonly Attachment[], text: string): { text: string; items: Attachment[] } {
    const chips = uniqueChips(text);
    const taken = new Set([...this.#kept.keys(), ...chips.map(({ id }) => id)]);
    const numbers = new Map<string, Chip>();
    const restored: Attachment[] = [];
    for (const chip of chips) {
      let { id } = chip;
      if (this.#kept.has(id)) {
        id = 1;
        while (taken.has(id)) id++;
      }
      taken.add(id);
      numbers.set(chipText(chip), { kind: chip.kind, id });
      const item = items.find((known) => known.id === chip.id && known.kind === chip.kind);
      if (!item) continue;
      const copy = { ...item, id };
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
  submit(items: readonly Attachment[], text: string): void {
    for (const kept of this.#kept.values()) if (items.includes(kept.item)) kept.sent = text;
  }

  /** Pi put a queued prompt back into the editor: its attachments belong to a draft again. */
  takeBack(items: readonly Attachment[]): void {
    for (const kept of this.#kept.values()) if (items.includes(kept.item)) delete kept.sent;
  }

  /**
   * Drops what no text names any more. To be called when a prompt is submitted: until then, undo can bring a deleted
   * chip back. What waits in Pi's queue stays.
   */
  prune(...texts: readonly string[]): void {
    const named = new Set(texts.flatMap((text) => this.active(text)));
    for (const [id, { item, sent }] of this.#kept) if (sent === undefined && !named.has(item)) this.#kept.delete(id);
  }

  /** A message reached the chat, and what came with it goes. */
  delivered(text: string, images: readonly string[]): void {
    const active = new Set(this.active(text));
    for (const [id, { item, sent }] of this.#kept) {
      if (sent === undefined || !active.has(item)) continue;
      const inside = isImage(item) ? images.includes(item.base64) : text.includes(referenceLine(item));
      if (inside || sent.trim() === text.trim()) this.#kept.delete(id);
    }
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
  #read(path: string): Attachment | undefined {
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
    const added = { ...item, id: this.#freeNumber(draft) };
    this.#kept.set(added.id, { item: added });
    this.#evict(`${draft} ${chipText(added)}`);
    if (isImage(added)) this.#compress(added);
    return added;
  }

  /**
   * No number that something still stands for is given away: undo can bring a deleted chip back, and a queued prompt
   * holds its own. They begin at 1 again once everything was sent.
   */
  #freeNumber(draft: string): number {
    const written = new Set(chipsIn(draft).map(({ id }) => id));
    let id = Math.max(0, ...this.#kept.keys()) + 1;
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
