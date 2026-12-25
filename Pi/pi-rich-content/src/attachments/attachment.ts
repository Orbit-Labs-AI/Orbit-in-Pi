import type { FileKind } from "../files/types.ts";
import type { Quote } from "../replies/quote.ts";

export type AttachmentMime = "image/png" | "image/jpeg" | "image/gif" | "image/webp";
export interface ImageDimensions {
  readonly widthPx: number;
  readonly heightPx: number;
}

interface BaseAttachment {
  readonly id: number;
  /** The user's own file; empty for a picture out of an earlier message whose file nobody knows. */
  readonly path: string;
  readonly name: string;
  sizeBytes: number;
}
export interface ImageAttachment extends BaseAttachment {
  readonly kind: "image";
  /** What is sent: the compressed image once compression finished, else the pasted bytes. */
  mimeType: AttachmentMime;
  base64: string;
  dimensions?: ImageDimensions | undefined;
  /** The pasted image, kept when compression replaced it. */
  original?: { readonly sizeBytes: number; readonly dimensions?: ImageDimensions | undefined } | undefined;
  /** Picked from the `@` list: the model gets the path too, since the prompt is about that file. */
  mentioned?: boolean | undefined;
  /** Background compression; awaited before the prompt is sent. */
  pending?: Promise<void> | undefined;
}
export interface FileAttachment extends BaseAttachment {
  readonly kind: Exclude<FileKind, "image">;
}
/** A passage the user answers to. What they say about it is text of the prompt, behind the chip. */
export interface ReplyAttachment {
  readonly id: number;
  readonly kind: "reply";
  readonly quote: Quote;
}
export type Attachment = ImageAttachment | FileAttachment | ReplyAttachment;

export const isImage = (item: Attachment): item is ImageAttachment => item.kind === "image";
export const isReply = (item: Attachment): item is ReplyAttachment => item.kind === "reply";
/** The user's own files, pictures among them. */
export const isFile = (item: Attachment): item is ImageAttachment | FileAttachment => item.kind !== "reply";

/** The passages among some attachments, by the numbers of their chips. */
export const quotesOf = (items: readonly Attachment[]): Map<number, Quote> =>
  new Map(items.filter(isReply).map(({ id, quote }) => [id, quote]));

/** Whether two attachments send the same thing, whatever their numbers. */
export function sameContent(one: Attachment, other: Attachment): boolean {
  if (isReply(one)) return isReply(other) && JSON.stringify(one.quote) === JSON.stringify(other.quote);
  if (isImage(one)) return isImage(other) && one.base64 === other.base64;
  return isFile(other) && one.path === other.path;
}

export const decodedSize = (base64: string): number =>
  Math.floor((base64.length * 3) / 4) - (base64.endsWith("==") ? 2 : Number(base64.endsWith("=")));
