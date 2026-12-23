import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import * as tui from "@earendil-works/pi-tui";
import { ARTIFACT_TOOL, type ArtifactDetails } from "../artifacts/report.ts";
import { displayName, displayPath } from "../files/names.ts";
import { fileType } from "../files/types.ts";
import { formatBytes } from "../kit/text.ts";
import { splitReferences } from "../messages/chips.ts";
import { textOf, type Content } from "../messages/content.ts";
import { detectImageMime } from "../pictures/assets.ts";
import { collectVisuals } from "../pictures/visuals.ts";

interface Item {
  /** The same however far the session grows, so the viewer finds its place again. */
  readonly key: string;
  readonly title: string;
}
export interface PictureItem extends Item {
  readonly kind: "picture";
  readonly data: string;
  readonly mimeType: string;
  readonly path?: string;
  readonly detail?: string;
  /** The user attached it: it opens beside the chat like every other attachment. */
  readonly attached?: boolean;
}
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

const MAX_PICTURE_BYTES = 64 * 1024 * 1024;

/** The item for a file, or one that says why there is no preview. A picture is read by `fileItem`. */
export function documentItem(path: string, title = displayName(path), key = `page:${path}`): PageItem | CardItem {
  const type = fileType(path);
  if (type?.reader) return { kind: "page", key, title, path, pictures: [] };
  const detail = type ? "This kind of file has no preview." : "The file is no longer there.";
  return { kind: "card", key, title, path, detail: `${displayName(path)}\n${detail}` };
}

export async function fileItem(path: string): Promise<MediaItem> {
  if (fileType(path)?.reader !== "picture") return documentItem(path);
  const { size } = await stat(path);
  const bytes = size <= MAX_PICTURE_BYTES ? await readFile(path) : Buffer.alloc(0);
  const format = detectImageMime(bytes);
  // Named like a picture, but none the terminal draws: the browser may know more.
  if (!format) return documentItem(path);
  return {
    kind: "picture",
    key: `file:${path}`,
    title: displayName(path),
    path,
    data: bytes.toString("base64"),
    mimeType: `image/${format}`,
    detail: `${formatBytes(size)} · ${displayPath(path)}`,
    attached: true,
  };
}

/** Codemode names the file it saved a picture to, and read the file it showed, in the text before the picture. */
const NAMED_FILE =
  /(?:^|\n)(?:\[Image saved to (.+) \(image\/[\w.+-]+, [^()\n]*\)\]\s*$|Read image file (.+) \[image\/[\w.+-]+\])/;
/** Names Pi gives its own temporary files say nothing about the picture. */
const TEMPORARY = /^pi-(?:codemode|clipboard)-[0-9a-f-]{8,}\./i;
const MAY_HOLD_VISUALS = /!\[|<img\b|mermaid/i;

/** The pictures among a message's content, each named by `title` unless the text before it names a file. */
function pictures(id: string, content: Content, title: (index: number) => string, attached = false): PictureItem[] {
  if (typeof content === "string") return [];
  const found: PictureItem[] = [];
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
      ...(attached ? { attached } : {}),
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

/** The pictures and files the user attached to a message, under the numbers of their chips. */
function attachedMedia(id: string, content: Content): MediaItem[] {
  const { body, references } = splitReferences(textOf(content));
  const chips = [...body.matchAll(/\[Image #\d+\]/g)].map(([chip]) => chip);
  return [
    ...pictures(id, content, (index) => chips[index] ?? `[Image #${index + 1}]`, true),
    ...references.filter(({ kind }) => kind !== "image").map(({ path }) => documentItem(path)),
  ];
}

function entryMedia(entry: SessionEntry): MediaItem[] {
  if (entry.type === "custom_message") return pictures(entry.id, entry.content, () => entry.customType);
  if (entry.type !== "message") return [];
  const { message } = entry;
  if (message.role === "user") return attachedMedia(entry.id, message.content);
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
  for (const item of entries.flatMap(entryMedia)) {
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
