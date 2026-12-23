import { plainLine, plainText } from "../kit/text.ts";
import { plainObject } from "../values.ts";

/** How deep a stored value is cleaned; nothing Pi shows is nested further. */
const MAX_DEPTH = 8;

/** One line of AGY's, such as a title; "…" says that it was longer. */
export function plainAgyLine(text: string, max = 200): string {
  const line = plainLine(text).trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** Entries of 0.0.13 and earlier kept AGY's escape sequences, and one of those can hide a part of a command. */
export function plainAgyData<T>(value: T, depth = 0): T {
  if (typeof value === "string") return plainText(value) as T;
  if (depth > MAX_DEPTH || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => plainAgyData(item, depth + 1)) as T;
  const fields = Object.entries(value).map(([name, item]) => [name, plainAgyData(item, depth + 1)]);
  return Object.fromEntries(fields) as T;
}

/** A message with plain texts and details; an image's data holds no escapes, and is long. */
export function plainAgyMessage<T extends { content?: unknown; details?: unknown }>(message: T): T {
  const { content, details } = message;
  const texts = Array.isArray(content)
    ? content.map((block) => (plainObject(block)?.type === "text" ? plainAgyData(block) : block))
    : plainAgyData(content);
  return { ...message, content: texts, details: plainAgyData(details) };
}
