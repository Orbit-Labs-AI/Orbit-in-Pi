import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { basename } from "node:path";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import * as tui from "@earendil-works/pi-tui";
import { ARTIFACT_TOOL, type ArtifactDetails } from "../artifacts/report.ts";
import { displayName, displayPath } from "../files/names.ts";
import { fileType } from "../files/types.ts";
import { formatBytes } from "../kit/text.ts";
import { AttachmentNumbers, chipText, splitReferences } from "../messages/chips.ts";
import { imagesOf, textOf, type Content } from "../messages/content.ts";
import { detectImageMime } from "../pictures/assets.ts";
import { photoStamp, type PhotoFile } from "../pictures/photo.ts";
import { PHOTO_LIMITS } from "../pictures/raster.mjs";
import { collectVisuals } from "../pictures/visuals.ts";
import { repliedIn, withoutPassages, type Replied } from "../replies/replied.ts";

interface Item {
  /** The same however far the session grows, so the viewer finds its place again. */
  readonly key: string;
  readonly title: string;
}
interface Picture extends Item {
  readonly kind: "picture";
  readonly path?: string;
  readonly detail?: string;
  /** The user attached it: it opens beside the chat like every other attachment. */
  readonly attached?: boolean;
}
type InlinePicture = Picture & { readonly data: string; readonly mimeType: string };
export type PictureItem = InlinePicture | (Picture & PhotoFile);
interface DiagramItem extends Item {
  readonly kind: "diagram";
  readonly source: string;
}
/** A picture an answer or a draft names; its file is read when it is shown. */
interface LinkItem extends Item {
  readonly kind: "link";
  readonly href: string;
}
/** A file the browser shows: an artifact, a web page or a document. */
export interface PageItem extends Item {
  readonly generated?: boolean;
  readonly kind: "page";
  readonly path: string;
  /** The pictures of it in the transcript. */
  readonly pictures: readonly string[];
}
export interface CardItem extends Item {
  readonly kind: "card";
  readonly path: string;
  readonly detail: string;
}
export type MediaItem = PictureItem | DiagramItem | LinkItem | PageItem | CardItem;

/** The item for a file, or one that says why there is no preview. */
export function documentItem(path: string, title = displayName(path), key = `page:${path}`): PageItem | CardItem {
  const type = fileType(path);
  if (type?.reader) return { kind: "page", key, title, path, pictures: [] };
  const detail = type ? "This kind of file has no preview." : "The file is no longer there.";
  return { kind: "card", key, title, path, detail: `${displayName(path)}\n${detail}` };
}

export async function fileItem(path: string): Promise<MediaItem> {
  if (fileType(path)?.reader !== "picture") return documentItem(path);
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    const { size } = info;
    if (!info.isFile() || size > PHOTO_LIMITS.bytes) return documentItem(path);
    const { buffer } = await file.read(Buffer.alloc(12), 0, 12, 0);
    const format = detectImageMime(buffer);
    if (!format) return documentItem(path);
    return {
      kind: "picture",
      key: `file:${path}`,
      title: displayName(path),
      path,
      file: path,
      stamp: photoStamp(info),
      mimeType: `image/${format}`,
      detail: `${formatBytes(size)} · ${displayPath(path)}`,
      attached: true,
    };
  } finally {
    await file.close();
  }
}

/** Codemode names the file it saved a picture to, and read the file it showed, in the text before the picture. */
const NAMED_FILE =
  /(?:^|\n)(?:\[Image saved to (.+) \(image\/[\w.+-]+, [^()\n]*\)\]\s*$|Read image file (.+) \[image\/[\w.+-]+\])/;
/** Names Pi gives its own temporary files say nothing about the picture. */
const TEMPORARY = /^pi-(?:codemode|clipboard)-[0-9a-f-]{8,}\./i;
const MAY_HOLD_VISUALS = /!\[|<img\b|mermaid/i;

/** The pictures among a message's content, each named by `title` unless the text before it names a file. */
function pictures(id: string, content: Content, title: (index: number) => string): InlinePicture[] {
  if (typeof content === "string") return [];
  const found: InlinePicture[] = [];
  let before = "";
  for (const block of content) {
    if (block.type === "text") before = block.text ?? "";
    if (block.type !== "image" || !block.data || !block.mimeType) continue;
    const [, saved, read] = NAMED_FILE.exec(before) ?? [];
    const path = saved ?? read;
    const name = path ? basename(path) : "";
    found.push({
      kind: "picture",
      key: `${id}:${found.length}`,
      title: name && !TEMPORARY.test(name) ? name : title(found.length),
      data: block.data,
      mimeType: block.mimeType,
      ...(path ? { path } : {}),
    });
    before = "";
  }
  return found;
}

export function markdownMedia(id: string, markdown: string): MediaItem[] {
  if (!MAY_HOLD_VISUALS.test(markdown)) return [];
  return collectVisuals(tui, markdown).map(({ kind, source, title }, index) => {
    const key = `${id}:${index}`;
    return kind === "mermaid" ? { kind: "diagram", key, title, source } : { kind: "link", key, title, href: source };
  });
}

function artifactOf(id: string, details: unknown, content: Content): PageItem | undefined {
  const { title, path, generated } = (details ?? {}) as Partial<ArtifactDetails>;
  if (typeof title !== "string" || typeof path !== "string") return undefined;
  const shown = pictures(id, content, () => title).map(({ data }) => data);
  return { kind: "page", key: `page:${path}`, title, path, pictures: shown, generated: generated === true };
}

/** The same labels identify a clicked chip and its position in the gallery, even for identical files. */
function attachedMedia(content: Content, replied: Replied | undefined, numbers: AttachmentNumbers): MediaItem[] {
  const { body, references } = splitReferences(textOf(content));
  const images = imagesOf(content);
  const numbered = numbers.assign(withoutPassages(body, replied), references, images.length);
  const media = new Map<number, MediaItem>();
  images.forEach(({ data, mimeType }, index) => {
    const id = numbered.imageIds[index]!;
    const key = chipText({ kind: "image", id });
    const path = numbered.references.find((ref) => ref.kind === "image" && ref.id === id)?.path;
    media.set(id, { kind: "picture", key, title: key, data, mimeType, attached: true, ...(path ? { path } : {}) });
  });
  for (const ref of numbered.references) {
    if (media.has(ref.id)) continue;
    const key = chipText(ref);
    media.set(ref.id, documentItem(ref.path, `${key} ${displayName(ref.path)}`, key));
  }
  return [...media.keys()].sort((a, b) => a - b).map((id) => media.get(id)!);
}

function entryMedia(entry: SessionEntry, replied: Replied | undefined, numbers: AttachmentNumbers): MediaItem[] {
  if (entry.type === "custom_message") return pictures(entry.id, entry.content, () => entry.customType);
  if (entry.type !== "message") return [];
  const { message } = entry;
  if (message.role === "user") return attachedMedia(message.content, replied, numbers);
  if (message.role === "assistant")
    return message.content.flatMap((block, index) =>
      block.type === "text" ? markdownMedia(`${entry.id}:${index}`, block.text) : [],
    );
  if (message.role !== "toolResult") return [];
  const { content, details, toolName } = message;
  const page = toolName === ARTIFACT_TOOL ? artifactOf(entry.id, details, content) : undefined;
  return page ? [page] : pictures(entry.id, content, () => `Picture from ${toolName}`);
}

/** Everything the session has shown, in order. An artifact stands once, where it was shown last. */
export function sessionMedia(entries: readonly SessionEntry[]): MediaItem[] {
  const items = new Map<string, MediaItem>();
  const numbers = new AttachmentNumbers();
  const known = new Map(entries.map((entry) => [entry.id, entry]));
  const session = { getEntry: (id: string) => known.get(id) };
  for (const item of entries.flatMap((entry) => entryMedia(entry, repliedIn(session, entry), numbers))) {
    const earlier = items.get(item.key);
    items.delete(item.key);
    const again = item.kind === "page" && earlier?.kind === "page";
    items.set(item.key, again ? { ...item, pictures: [...earlier.pictures, ...item.pictures] } : item);
  }
  return [...items.values()];
}

export function pictureItem(items: readonly MediaItem[], data: string): MediaItem | undefined {
  return items.findLast((item) =>
    item.kind === "picture" ? item.data === data : item.kind === "page" && item.pictures.includes(data),
  );
}
