import type { JsonRecord } from "../kit/json.ts";
import { asNonEmptyString, asRecord, plainObject, trimmedString } from "../values.ts";

/** Audio, video or a PDF inside a prompt, which AGY takes since 1.5.27. */
export interface MediaBlock {
  readonly kind: "audio" | "resource";
  readonly mimeType: string;
  readonly data: string;
  readonly uri?: string;
}

const AUDIO = /^audio\//i;
const EMBEDDED = /^(?:audio\/|video\/|application\/pdf$)/i;

function media(
  { mimeType, uri }: JsonRecord,
  content: unknown,
  accepted: RegExp,
  kind?: MediaBlock["kind"],
): MediaBlock | undefined {
  const [type, data, place] = [asNonEmptyString(mimeType), asNonEmptyString(content), trimmedString(uri)];
  if (!type || !data || !accepted.test(type)) return undefined;
  return {
    kind: kind ?? (AUDIO.test(type) ? "audio" : "resource"),
    mimeType: type,
    data,
    ...(place ? { uri: place } : {}),
  };
}

export function mediaOf(raw: unknown): MediaBlock | undefined {
  const block = asRecord(plainObject(raw));
  if (block.type === "audio") return media({ mimeType: block.mimeType }, block.data, AUDIO);
  if (block.type === "file" || block.type === "document") return media(block, block.data, EMBEDDED);
  if (block.type !== "resource") return undefined;
  const resource = asRecord(block.resource);
  return media(resource, resource.blob, EMBEDDED, "resource");
}
