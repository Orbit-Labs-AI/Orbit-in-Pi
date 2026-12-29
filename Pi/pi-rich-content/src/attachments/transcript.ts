import { dirname } from "node:path";
import { parseSkillBlock, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import {
  getCapabilities,
  Image,
  Text,
  type Component,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import { displayName, displayPath } from "../files/names.ts";
import { patchMethods, type MethodPatch } from "../host/patch.ts";
import type { SessionScope } from "../host/scope.ts";
import { cellWidth, wrapText } from "../kit/layout/cells.ts";
import { translationsIn } from "../kit/prompt.ts";
import { plural } from "../kit/text.ts";
import { AttachmentNumbers, chipText, type NumberedAttachments, type Reference } from "../messages/chips.ts";
import { imagesOf, textOf, type Content, type SentImage } from "../messages/content.ts";
import { imageSize } from "../pictures/fit-picture.ts";
import { repliedIn, withoutHints, type Replied } from "../replies/replied.ts";
import { describePassage } from "../replies/reply.ts";
import { decodedSize, type AttachmentMime, type ReplyAttachment } from "./attachment.ts";
import type { ChipGroup, ChipLinks } from "./chip-links.ts";
import { describePicture } from "./describe.ts";
import {
  captionOf,
  pictureItemOf,
  referenceItem,
  targetOf,
  type AttachmentItem,
  type NumberedPicture,
} from "./items.ts";
import type { PngCache } from "./png-cache.ts";
import { partsOf, sentPrompts, skillInvocation } from "./sent.ts";

interface UserMessage {
  text: string;
  readonly outputPad?: number;
  readonly messageId?: string;
  readonly children: Component[];
  rebuild(): void;
  render(width: number): string[];
  addChild(child: Component): void;
  invalidate(): void;
}

interface SentAttachments {
  readonly body: string;
  readonly pictures: readonly NumberedPicture[];
  readonly files: readonly Reference[];
  readonly replies: readonly ReplyAttachment[];
}

const passageLabel = (item: ReplyAttachment, i: number): string => chipText(item) + (i ? ":" + i : "");
const visiblePrompt = (text: string): string =>
  text.startsWith("<skill ") ? (parseSkillBlock(text)?.userMessage ?? text) : text;

const MAX_PENDING = 16;
const WIDTH = 52;
const ROWS = { alone: 14, among: 8 };

type Labels = NumberedAttachments & Pick<ReturnType<typeof partsOf>, "replies">;

function numbered(
  numbers: AttachmentNumbers,
  text: string,
  images: readonly SentImage[],
  replied?: Replied,
  instruction?: string,
): Labels {
  const { body, references, replies } = partsOf(text, replied, instruction);
  return { ...numbers.assign(body, references, images.length), replies };
}

function attachmentsOf(text: string, { images, replied, labels }: Brought): SentAttachments {
  const {
    body,
    references,
    imageIds,
    replies: known,
  } = labels ?? numbered(new AttachmentNumbers(), text, images, replied);
  const pictures = images.map((image, index): NumberedPicture => {
    const { data, mimeType } = image;
    const id = imageIds[index]!;
    const known = sentPrompts().picture(image);
    const path = references.find((item) => item.kind === "image" && item.id === id)?.path ?? known?.path;
    return {
      id,
      data,
      mimeType: mimeType as AttachmentMime,
      name: path ? displayName(path) : known?.name,
      path: path || undefined,
      sizeBytes: known?.sizeBytes ?? decodedSize(data),
      original: known?.original,
      dimensions: imageSize(data, mimeType),
    };
  });
  const shown = new Set(pictures.map(({ id }) => id));
  const files = references.filter(({ id, kind }) => kind !== "image" || !shown.has(id));
  const replies = Array.from(known, ([id, reply]): ReplyAttachment => ({ id, kind: "reply", ...reply }));
  return { body, pictures, files, replies };
}

const itemsOf = ({ files, pictures }: Pick<SentAttachments, "files" | "pictures">): AttachmentItem[] => [
  ...pictures.map(pictureItemOf),
  ...files.map(referenceItem),
];

class ClickablePicture extends Image {
  readonly #open: () => void;

  constructor(open: () => void, ...image: ConstructorParameters<typeof Image>) {
    super(...image);
    this.#open = open;
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type !== "click" || event.button !== "left") return undefined;
    this.#open();
    return { handled: true };
  }
}

/** A label and what it stands for, whose further rows begin where its words do. */
class Caption implements Component {
  readonly #label: string;
  readonly #text: string;
  readonly #paint: (row: string) => string;
  #drawn: { readonly width: number; readonly rows: string[] } | undefined;

  constructor(label: string, text: string, paint: (row: string) => string) {
    this.#label = label;
    this.#text = text;
    this.#paint = paint;
  }

  render(width: number): string[] {
    if (this.#drawn?.width !== width) {
      const indent = cellWidth(this.#label);
      const rows = wrapText(this.#text, Math.max(1, width - indent - 1));
      const lead = (index: number): string => (index ? " ".repeat(indent) : this.#label);
      this.#drawn = { width, rows: rows.map((row, index) => lead(index) + this.#paint(row)) };
    }
    return this.#drawn.rows;
  }

  invalidate(): void {
    this.#drawn = undefined;
  }
}

/** What came with a message and does not stand in its text. */
interface Brought {
  readonly labels?: Labels | undefined;
  readonly images: readonly SentImage[];
  readonly replied?: Replied | undefined;
}

interface TranscriptOptions {
  readonly scope: SessionScope;
  readonly links: ChipLinks;
  readonly pngs: PngCache;
}

export class SentChips {
  readonly #options: TranscriptOptions;
  readonly #numbers = new AttachmentNumbers();
  readonly #labels = new Map<string, Labels>();
  readonly #patch: MethodPatch | undefined;
  /** For messages whose component Pi makes before their entry is in the session. */
  readonly #pending: (Brought & { readonly text: string })[] = [];
  readonly #brought = new WeakMap<UserMessage, Brought>();
  /** Names the links of a message; one that is being sent has no entry in the session yet. */
  readonly #names = new WeakMap<UserMessage, string>();
  #unnamed = 0;
  readonly #shown = new Set<WeakRef<UserMessage>>();
  readonly #known = new WeakSet<UserMessage>();

  constructor(options: TranscriptOptions) {
    this.#options = options;
    const { sessionManager } = options.scope.ctx;
    const branch = sessionManager.getBranch();
    const translations = translationsIn(branch);
    for (const entry of branch) {
      if (entry.type !== "message" || entry.message.role !== "user") continue;
      const { content } = entry.message;
      const text = visiblePrompt(textOf(content));
      const images = imagesOf(content);
      if (!images.length && !text.includes(" #")) continue;
      const labels = numbered(
        this.#numbers,
        text,
        images,
        repliedIn(sessionManager, entry),
        translations.get(entry.id)?.instruction,
      );
      if (images.length || labels.references.length || labels.replies.size) this.#labels.set(entry.id, labels);
    }
    // SAFETY: rebuild is a private method of Pi's component; patchMethods replaces it only when it is there.
    const prototype = UserMessageComponent.prototype as unknown as UserMessage;
    const show = (message: UserMessage, rebuild: () => void) => this.#rebuild(message, rebuild);
    const built = new WeakSet<UserMessage>();
    this.#patch = patchMethods(prototype, { owner: "sent-chips" }, (native) => ({
      rebuild() {
        built.add(this);
        show(this, () => native.rebuild.call(this));
      },
      render(width) {
        // On /reload Pi rebuilds the chat before the new session_start installs these hooks.
        if (!built.has(this)) this.rebuild();
        return native.render.call(this, width);
      },
    }));
  }

  get lastNumber(): number {
    return this.#numbers.last;
  }

  latest(): AttachmentItem[] {
    const { sessionManager } = this.#options.scope.ctx;
    for (const entry of sessionManager.getBranch().toReversed()) {
      if (entry.type !== "message" || entry.message.role !== "user") continue;
      const { content } = entry.message;
      const items = itemsOf(
        attachmentsOf(textOf(content), {
          images: imagesOf(content),
          replied: repliedIn(sessionManager, entry),
          labels: this.#labels.get(entry.id),
        }),
      );
      if (items.length) return items;
    }
    return [];
  }

  messageStart(content: Content, replied?: Replied): void {
    const images = imagesOf(content);
    const text = visiblePrompt(textOf(content));
    const labels = numbered(
      this.#numbers,
      text,
      images,
      replied,
      replied ? sentPrompts().find(skillInvocation(withoutHints(textOf(content), replied)))?.instruction : undefined,
    );
    if (images.length || replied || labels.references.length) this.#pending.push({ text, images, replied, labels });
    if (this.#pending.length > MAX_PENDING) this.#pending.shift();
  }

  readonly refresh = (): void => {
    // A copy: rebuild() registers messages, and a Set's iteration also visits those, which never ended once.
    for (const ref of Array.from(this.#shown)) {
      const message = ref.deref();
      if (!message) this.#shown.delete(ref);
      message?.rebuild();
      message?.invalidate();
    }
    this.#options.scope.requestRender();
  };

  dispose(): void {
    this.#patch?.undo();
    this.#shown.clear();
  }

  #rebuild(message: UserMessage, rebuild: () => void): void {
    const { links, scope } = this.#options;
    const { text } = message;
    if (!scope.enabled || !scope.settings.get("attachments.transcript")) {
      rebuild();
      // Its chips come as soon as they are turned on.
      if (text.includes(" #")) this.#remember(message);
      return;
    }
    const sent = attachmentsOf(text, this.#broughtBy(message));
    // The chips are shown, not the appended paths; the model still gets those.
    message.text = sent.body;
    try {
      rebuild();
    } finally {
      message.text = text;
    }
    const { files, pictures, replies } = sent;
    if (!files.length && !pictures.length && !replies.length) return;
    this.#remember(message);
    const targets = [
      ...pictures.map(({ id, path }) => ({ label: chipText({ kind: "image", id }), path })),
      ...files.map(targetOf),
      ...replies.flatMap((reply) => reply.passages.map((quote, i) => ({ label: passageLabel(reply, i), quote }))),
    ];
    const group = links.group(this.#nameOf(message)).set(targets, () => itemsOf(sent));
    const [body] = message.children;
    if (body) {
      const render = body.render.bind(body);
      body.render = (width) => group.rows(render(width));
    }
    this.#captions(message, sent, group);
  }

  #remember(message: UserMessage): void {
    if (this.#known.has(message)) return;
    this.#known.add(message);
    this.#shown.add(new WeakRef(message));
  }

  #captions(message: UserMessage, { files, pictures, replies }: SentAttachments, group: ChipGroup): void {
    const { theme } = this.#options.scope.ctx.ui;
    const pad = " ".repeat(Math.max(1, message.outputPad ?? 1));
    const chip = (label: string): string => `${pad}${group.link(theme.fg("accent", label), label)} `;
    /** The words of a caption lead where its label does. */
    const caption = (label: string, detail: string, lead = chip(label)): void =>
      message.addChild(new Caption(lead, detail, (row) => group.link(theme.fg("muted", row), label)));
    for (const reply of replies) {
      const lead = chip(chipText(reply));
      if (reply.comment) message.addChild(new Caption(lead, reply.comment, (row) => row));
      reply.passages.forEach((passage, i) =>
        caption(passageLabel(reply, i), describePassage(passage), reply.comment || i ? `${pad}  ` : lead),
      );
    }
    pictures.forEach((picture, index) => {
      caption(chipText({ kind: "image", id: picture.id }), describePicture(picture));
      const shown = this.#picture(picture, pictures.length === 1, () => group.open(index));
      if (shown) message.addChild(shown);
    });
    for (const file of files) {
      // The folder too: a chip with only the name hid which file the model was given.
      const place = `${captionOf(file, displayName(file.path))} · ${displayPath(dirname(file.path))}`;
      caption(chipText(file), file.missing ? `${place} · no longer there` : place);
    }
    // Text at the end, so the terminal's prompt-zone mark never lands on a row reserved for a picture.
    const footer = this.#footer(replies.length, pictures.length + files.length);
    message.addChild(new Text(theme.fg("dim", footer), pad.length, 0));
  }

  #nameOf(message: UserMessage): string {
    const name = this.#names.get(message) ?? message.messageId ?? `live${++this.#unnamed}`;
    this.#names.set(message, name);
    return name;
  }

  #footer(replies: number, attachments: number): string {
    const { scope } = this.#options;
    const key = scope.shortcut("keys.attachments");
    const ways = [
      ...(replies ? [plural(replies, "reply", "replies")] : []),
      ...(attachments ? [plural(attachments, "attachment")] : []),
      ...(scope.surface.fullscreen ? ["click a label to view it"] : []),
      ...(key && attachments ? [`${key} for the gallery`] : []),
    ];
    return ways.join(" · ");
  }

  #broughtBy(message: UserMessage): Brought {
    const known = this.#brought.get(message);
    if (known) return known;
    const { sessionManager } = this.#options.scope.ctx;
    const entry = message.messageId ? sessionManager.getEntry(message.messageId) : undefined;
    let brought: Brought = { images: [] };
    if (entry?.type === "message" && entry.message.role === "user")
      brought = {
        images: imagesOf(entry.message.content),
        replied: repliedIn(sessionManager, entry),
        labels: this.#labels.get(entry.id),
      };
    const waiting =
      brought.labels || brought.images.length ? -1 : this.#pending.findIndex(({ text }) => text === message.text);
    if (waiting >= 0) brought = this.#pending.splice(waiting, 1)[0] ?? brought;
    this.#brought.set(message, brought);
    return brought;
  }

  #picture(
    { data, dimensions, id, mimeType, name }: NumberedPicture,
    alone: boolean,
    open: () => void,
  ): Component | undefined {
    const { pngs, scope } = this.#options;
    const protocol = getCapabilities().images;
    if (!protocol || !scope.surface.showImages) return undefined;
    const kitty = protocol === "kitty";
    const shown = kitty ? pngs.get(data, mimeType, this.refresh) : data;
    if (!shown) return undefined;
    const { theme } = scope.ctx.ui;
    const look = { fallbackColor: (text: string) => theme.fg("dim", text) };
    const filename = name ?? chipText({ kind: "image", id });
    const size = { maxWidthCells: WIDTH, maxHeightCells: alone ? ROWS.alone : ROWS.among, filename };
    return new ClickablePicture(
      open,
      shown,
      kitty ? "image/png" : mimeType,
      look,
      size,
      kitty ? imageSize(shown, "image/png") : dimensions,
    );
  }
}
