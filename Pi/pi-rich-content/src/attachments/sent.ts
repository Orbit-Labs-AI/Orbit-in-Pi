import { parseSkillBlock } from "@earendil-works/pi-coding-agent";
import { displayName } from "../files/names.ts";
import { isRecord } from "../kit/json.ts";
import { processState } from "../kit/process-state.ts";
import { hasReplyHead, takeApart, unfold, type Reply } from "../kit/prompt.ts";
import { referenceLine, splitReferences, uniqueChips, type Reference } from "../messages/chips.ts";
import type { SentImage } from "../messages/content.ts";
import { withoutHints, type Replied } from "../replies/replied.ts";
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
  readonly history?: string;
  readonly typed?: string;
  submitted?: string;
  instruction?: string;
}

/** As many prompts as Pi's own history. The pictures of a running session are shared with it. */
const MAX_PROMPTS = 100;
const MAX_BYTES = 64 * 1024 * 1024;

export const matches = (prompt: SentPrompt, text: string): boolean =>
  prompt.body === text ||
  prompt.text === text ||
  prompt.typed === text ||
  prompt.submitted === text ||
  prompt.history === text;

function bytesOf({ items }: SentPrompt): number {
  return items.reduce((total, item) => {
    if (isImage(item)) return total + item.base64.length;
    if (isReply(item))
      return total + item.comment.length + item.passages.reduce((size, passage) => size + passage.text.length, 0);
    return total;
  }, 0);
}

interface SentState {
  prompts: SentPrompt[];
  sources: WeakMap<SentImage, ImageAttachment>;
  /** Pi fills the editor with this message after /tree or /fork. */
  expected?: SentPrompt;
  /** The editor and its undo stack survive /reload. */
  draft?: { session: string; entries: readonly Kept[] };
}

// Share only data: keeping the class instance here would also keep the first extension and run its old methods.
const state = processState<SentState>(
  "orbit.pi-rich-content.sent-prompts.v2",
  () => ({ prompts: [], sources: new WeakMap() }),
  (value): value is SentState => isRecord(value) && Array.isArray(value.prompts) && value.sources instanceof WeakMap,
);

class SentPrompts {
  get expected(): SentState["expected"] {
    return state.expected;
  }

  set expected(prompt: SentState["expected"]) {
    state.expected = prompt;
  }

  get draft(): SentState["draft"] {
    return state.draft;
  }

  set draft(draft: SentState["draft"]) {
    state.draft = draft;
  }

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
    state.prompts = [...state.prompts.filter((known) => !same(known)), prompt];
    while (state.prompts.length > MAX_PROMPTS || this.#bytes > MAX_BYTES) state.prompts.shift();
  }

  /** Adds a prompt that was sent before all of these, unless a later one has its text. False when there is no room. */
  addOlder(prompt: SentPrompt): boolean {
    if (!prompt.items.length || this.find(prompt.text)) return true;
    if (state.prompts.length >= MAX_PROMPTS || this.#bytes + bytesOf(prompt) > MAX_BYTES) return false;
    state.prompts.unshift(prompt);
    return true;
  }

  find(text: string): SentPrompt | undefined {
    return state.prompts.findLast((prompt) => matches(prompt, text));
  }

  /** Pi keeps the image blocks of the message. Identical bytes need not come from the same file. */
  remember(text: string, images: readonly SentImage[]): void {
    const pictures = this.find(text)?.items.filter(isImage);
    if (pictures?.length !== images.length) return;
    images.forEach((image, index) => {
      const item = pictures[index];
      if (item?.base64 === image.data) state.sources.set(image, item);
    });
  }

  picture(image: SentImage): ImageAttachment | undefined {
    const source = state.sources.get(image);
    if (source) return source;
    // Pi can also reconstruct a message, or another extension can rewrite it. Never guess between two files.
    const same = state.prompts
      .flatMap((prompt) => prompt.items.filter(isImage))
      .filter((item) => item.base64 === image.data);
    return same.every((item) => item.path === same[0]?.path) ? same.at(-1) : undefined;
  }

  clear(): void {
    state.prompts = [];
    state.sources = new WeakMap();
    this.expected = undefined;
    this.draft = undefined;
  }

  get #bytes(): number {
    return state.prompts.reduce((total, prompt) => total + bytesOf(prompt), 0);
  }
}

const current = new SentPrompts();
export const sentPrompts = (): SentPrompts => current;

interface AttachmentSources {
  known(image: SentImage): Pick<ImageAttachment, "path" | "original"> | undefined;
  dimensions(image: SentImage): ImageDimensions | undefined;
  file(path: string, id: number): Attachment | undefined;
  warn(message: string): void;
}

interface SentParts {
  readonly body: string;
  readonly references: Reference[];
  readonly replies: ReadonlyMap<number, Reply>;
}

export function skillInvocation(text: string): string {
  const skill = text.startsWith("<skill ") ? parseSkillBlock(text) : undefined;
  return skill?.userMessage ? `/skill:${skill.name} ${skill.userMessage}` : text;
}

/** A sent message taken apart: the prompt as the user wrote it, the files it names and the passages it answers to. */
export function partsOf(text: string, replied?: Replied, instruction?: string): SentParts {
  const { body: said, references } = splitReferences(withoutHints(text, replied));
  const body = instruction && said.endsWith("\n\n" + instruction) ? said.slice(0, -instruction.length - 2) : said;
  const parts = replied && takeApart(body, replied.replies);
  return { body: parts?.prompt ?? body, references, replies: parts?.replies ?? new Map() };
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
  original?: string,
): SentPrompt {
  let input = skillInvocation(text);
  if (original !== undefined) {
    try {
      input = hasReplyHead(original) ? original : unfold(withoutHints(input, replied)).restore(original);
    } catch {
      sources.warn("The saved translation no longer matches its reply chips. Using the message as sent.");
    }
  }
  const { body, replies, references } = partsOf(input, replied);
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
  for (const [id, reply] of replies) items.push({ id, kind: "reply", ...reply });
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
  return {
    body: kept.length ? `${body}\n\n${kept.join("\n")}` : body,
    text,
    items,
    ...(original === undefined ? {} : { typed: original }),
  };
}
