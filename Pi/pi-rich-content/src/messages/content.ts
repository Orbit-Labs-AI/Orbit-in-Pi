/** What Pi stores as the content of a message. */
export type Content = string | readonly { type?: string; text?: string; data?: string; mimeType?: string }[];

export interface SentImage {
  readonly data: string;
  readonly mimeType: string;
}

/** The text of a message as Pi itself reads it: the blocks without anything between them. */
export const textOf = (content: Content): string =>
  typeof content === "string"
    ? content
    : content.map(({ type, text }) => (type === "text" ? (text ?? "") : "")).join("");

export function imagesOf(content: Content): SentImage[] {
  if (typeof content === "string") return [];
  return content.filter((part): part is SentImage => part.type === "image" && !!part.data && !!part.mimeType);
}
