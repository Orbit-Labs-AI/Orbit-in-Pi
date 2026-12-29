import { formatBytes } from "../kit/text.ts";
import { describePassage } from "../replies/reply.ts";
import {
  isReply,
  type Attachment,
  type FileAttachment,
  type ImageAttachment,
  type ImageDimensions,
  type ReplyAttachment,
} from "./attachment.ts";

const pixels = (size: ImageDimensions | undefined): string | undefined => size && `${size.widthPx}×${size.heightPx}`;

export type PictureFacts = Pick<ImageAttachment, "mimeType"> &
  Partial<Pick<ImageAttachment, "name" | "sizeBytes" | "dimensions" | "original" | "pending">>;

/** `name · 3024×1964 · 2.4 MB`, or after compression `name · 3024×1964 → 2000×1299 · 2.4 MB → 412 KB`. */
export function describePicture({ dimensions, mimeType, name, original, pending, sizeBytes }: PictureFacts): string {
  const now = pixels(dimensions);
  const before = pixels(original?.dimensions);
  const size = sizeBytes === undefined ? mimeType.replace(/^image\//, "").toUpperCase() : formatBytes(sizeBytes);
  return [
    name,
    before && now && before !== now ? `${before} → ${now}` : now,
    original ? `${formatBytes(original.sizeBytes)} → ${size}` : size,
    pending && !original ? "compressing…" : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** `name · size`; folders show only their name. */
export function describeFile({
  kind,
  name,
  sizeBytes,
}: Pick<ImageAttachment | FileAttachment, "kind" | "name"> & { sizeBytes?: number | undefined }): string {
  return kind === "folder" || sizeBytes === undefined ? name : `${name} · ${formatBytes(sizeBytes)}`;
}

/** What a reply is about: its first passage, and how many there are. */
export function aboutReply({ passages }: Pick<ReplyAttachment, "passages">): string {
  return (passages.length === 1 ? "" : `${passages.length} passages · `) + describePassage(passages[0]);
}

/** What stands behind the label of an attachment of the draft: a file or, for a reply, what the user wrote. */
export function describeDraft(item: Attachment): string {
  if (isReply(item)) return item.comment || aboutReply(item);
  return item.kind === "image" ? describePicture(item) : describeFile(item);
}
