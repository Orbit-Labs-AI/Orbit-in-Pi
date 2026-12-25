import { displayName } from "../files/names.ts";
import { processState } from "../kit/process-state.ts";
import { referenceLine, splitReferences, uniqueChips, type Reference } from "../messages/chips.ts";
import type { SentImage } from "../messages/content.ts";
import type { Quote } from "../replies/quote.ts";
import { withoutPassages, type Replied } from "../replies/replied.ts";
import {
  decodedSize,
  isImage,
  isReply,
  sameContent,
  type Attachment,
  type AttachmentMime,
  type ImageAttachment,
  type ImageDimensions,
} from "./attachment.ts";
import type { Kept } from "./store.ts";

export interface SentPrompt {
  readonly body: string;
  readonly text: string;
  readonly items: readonly Attachment[];
}

/** As many prompts as Pi's own history. The pictures of a running session are shared with it. */
const MAX_PROMPTS = 100;
const MAX_BYTES = 64 * 1024 * 1024;

function bytesOf({ items }: SentPrompt): number {
  const held = items.map((item) => (isImage(item) ? item.base64 : isReply(item) && item.quote.text) || "");
  return held.reduce((total, { length }) => total + length, 0);
}

/**
 * The prompts sent lately with attachments, for one that is taken back into the editor. Pi loads the extension anew for
 * every session but keeps the input history, so the process holds them.
 */
class SentPrompts {
  #prompts: SentPrompt[] = [];
  #sources = new WeakMap<SentImage, ImageAttachment>();
  /** The very message the user goes back to with /tree or /fork: its text is what Pi puts into the editor next. */
  expected: SentPrompt | undefined;
  /** Pi keeps the editor, including its undo stack, while it reloads extensions. */
  draft: { session: string; entries: readonly Kept[] } | undefined;

  /** The latest prompt with a text counts, as in Pi's history. */
  add(prompt: SentPrompt): void {
    // Two messages may have identical chips and words but different pictures. /tree can return to either.
    const same = (known: SentPrompt): boolean =>
      known.text === prompt.text &&
      known.items.length === prompt.items.length &&
      known.items.every((item, index) => {
        const next = prompt.items[index];
        if (!next || !sameContent(item, next)) return false;
        // The same pixels may come from two files.
        return isReply(item) || isReply(next) || item.path === next.path;
      });
    this.#prompts = [...this.#prompts.filter((known) => !same(known)), prompt];
    while (this.#prompts.length > MAX_PROMPTS || this.#bytes > MAX_BYTES) this.#prompts.shift();
  }

  /** Adds a prompt that was sent before all of these, unless a later one has its text. False when there is no room. */
  addOlder(prompt: SentPrompt): boolean {
    if (!prompt.items.length || this.find(prompt.body)) return true;
    if (this.#prompts.length >= MAX_PROMPTS || this.#bytes + bytesOf(prompt) > MAX_BYTES) return false;
    this.#prompts.unshift(prompt);
    return true;
  }

  find(text: string): SentPrompt | undefined {
    return this.#prompts.findLast((prompt) => prompt.body === text || prompt.text === text);
  }

  /** Pi keeps the image blocks of the message. Identical bytes need not come from the same file. */
  remember(text: string, images: readonly SentImage[]): void {
    const pictures = this.find(text)?.items.filter(isImage);
    if (pictures?.length !== images.length) return;
    images.forEach((image, index) => {
      const item = pictures[index];
      if (item?.base64 === image.data) this.#sources.set(image, item);
    });
  }

  picture(image: SentImage): ImageAttachment | undefined {
    const source = this.#sources.get(image);
    if (source) return source;
    // Pi can also reconstruct a message, or another extension can rewrite it. Never guess between two files.
    const same = this.#prompts
      .flatMap((prompt) => prompt.items.filter(isImage))
      .filter((item) => item.base64 === image.data);
    return same.every((item) => item.path === same[0]?.path) ? same.at(-1) : undefined;
  }

  clear(): void {
    this.#prompts = [];
    this.#sources = new WeakMap();
    this.expected = undefined;
    this.draft = undefined;
  }

  get #bytes(): number {
    return this.#prompts.reduce((total, prompt) => total + bytesOf(prompt), 0);
  }
}

/** The prompts this process sent, whichever load of the extension sent them. */
export const sentPrompts = (): SentPrompts =>
  processState(
    "orbit.pi-rich-content.sent-prompts",
    () => new SentPrompts(),
    // Another load made it with another copy of the class; its methods are the same.
    (value): value is SentPrompts => typeof (value as SentPrompts | undefined)?.remember === "function",
  );

interface AttachmentSources {
  known(image: SentImage): Pick<ImageAttachment, "path" | "original"> | undefined;
  dimensions(image: SentImage): ImageDimensions | undefined;
  file(path: string, id: number): Attachment | undefined;
}

interface SentParts {
  readonly body: string;
  readonly references: Reference[];
  readonly quotes: ReadonlyMap<number, Quote>;
}

/** A sent message taken apart: the prompt as the user wrote it, the files it names and the passages it answers to. */
export function partsOf(text: string, replied?: Replied): SentParts {
  const { body: sent, references } = splitReferences(text);
  const body = withoutPassages(sent, replied);
  // A message that another extension changed is shown as the model got it.
  return { body, references, quotes: replied && body !== sent ? replied.quotes : new Map() };
}

/**
 * A sent message as a prompt: its pictures from the message itself, in the order of their chips, and its files from their
 * reference lines. With another number of pictures than chips nobody can tell which is which, so none is taken.
 */
export function promptOf(
  text: string,
  images: readonly SentImage[],
  replied: Replied | undefined,
  sources: AttachmentSources,
): SentPrompt {
  const { body, quotes, references } = partsOf(text, replied);
  const chips = uniqueChips(body);
  const pictures = chips.filter(({ kind }) => kind === "image");
  const items: Attachment[] =
    images.length === pictures.length
      ? images.map((image, index): ImageAttachment => {
          const { data, mimeType } = image;
          const id = pictures[index]?.id ?? index + 1;
          const known = sources.known(image);
          const named = references.find((reference) => reference.id === id)?.path;
          const path = named ?? known?.path ?? "";
          return {
            id,
            kind: "image",
            path,
            name: path ? displayName(path) : `picture.${mimeType.replace(/^image\//, "")}`,
            mimeType: mimeType as AttachmentMime,
            base64: data,
            sizeBytes: decodedSize(data),
            dimensions: sources.dimensions(image),
            original: known?.original,
            mentioned: named !== undefined || undefined,
          };
        })
      : [];
  for (const [id, quote] of quotes) items.push({ id, kind: "reply", quote });
  const found = new Set(items.map(({ id }) => id));
  for (const { id, kind, path } of references) {
    if (found.has(id) || !chips.some((chip) => chip.id === id && chip.kind === kind)) continue;
    const file = sources.file(path, id);
    if (file?.kind !== kind) continue;
    items.push(file);
    found.add(id);
  }
  // A line whose chip did not come back stays in the text: it is all the model gets of that file.
  const kept = references.filter(({ id }) => !found.has(id)).map(referenceLine);
  return { body: kept.length ? `${body}\n\n${kept.join("\n")}` : body, text, items };
}
