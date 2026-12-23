import type { FileKind } from "../files/types.ts";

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
interface FileAttachment extends BaseAttachment {
  readonly kind: Exclude<FileKind, "image">;
}
export type Attachment = ImageAttachment | FileAttachment;

export const isImage = (item: Attachment): item is ImageAttachment => item.kind === "image";

export const decodedSize = (base64: string): number =>
  Math.floor((base64.length * 3) / 4) - (base64.endsWith("==") ? 2 : Number(base64.endsWith("=")));
