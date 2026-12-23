import { statSync } from "node:fs";
import { displayName } from "../files/names.ts";
import { chipText, type Reference } from "../messages/chips.ts";
import { documentItem, type CardItem, type PageItem, type PictureItem } from "../viewer/media.ts";
import { isImage, type Attachment } from "./attachment.ts";
import { describeFile, describePicture, type PictureFacts } from "./describe.ts";

export type AttachmentItem = (PictureItem | PageItem | CardItem) & { readonly label: string };

/** A picture with the number of its chip and what is known about its file. */
export interface NumberedPicture extends PictureFacts {
  readonly id: number;
  readonly data: string;
  readonly path?: string | undefined;
}

export function pictureItemOf({ id, data, path, ...facts }: NumberedPicture): AttachmentItem {
  const label = chipText({ kind: "image", id });
  return {
    kind: "picture",
    key: label,
    label,
    title: facts.name ?? label,
    data,
    mimeType: facts.mimeType,
    detail: describePicture(facts),
    attached: true,
    ...(path ? { path } : {}),
  };
}

export function referenceItem({ path, ...chip }: Reference): AttachmentItem {
  const label = chipText(chip);
  return { ...documentItem(path, displayName(path), `${label}:${path}`), label };
}

export const itemOf = (item: Attachment): AttachmentItem =>
  isImage(item) ? pictureItemOf({ ...item, data: item.base64 }) : referenceItem(item);

export const targetOf = ({ id, kind, path }: Reference): { label: string; path: string } => ({
  label: chipText({ id, kind }),
  path,
});

/** A file's caption in the transcript. The size is that of now: the file is not copied, so it may have changed. */
export function captionOf({ kind, path }: Reference, name: string): string {
  return describeFile({ kind, name, sizeBytes: kind === "folder" ? undefined : sizeOf(path) });
}

function sizeOf(path: string): number | undefined {
  try {
    return statSync(path).size;
  } catch {
    return undefined;
  }
}
