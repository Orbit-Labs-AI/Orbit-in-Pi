import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { isRecord, type JsonRecord } from "./kit/json.ts";

const CHARACTERS_PER_TOKEN = 4;
/** What an image counts for in an estimate, in characters. */
const IMAGE_CHARACTERS = 4800;

const text = (value: unknown): string => (typeof value === "string" ? value : "");

export const lengthOf = (value: unknown): number => text(value).length;

export function estimatedTokens(characters: number): number {
  return Math.ceil(characters / CHARACTERS_PER_TOKEN);
}

export function blocksOf(content: unknown): JsonRecord[] {
  return Array.isArray(content) ? content.filter(isRecord) : [];
}

export function jsonLength(value: unknown): number {
  try {
    return JSON.stringify(value)?.length ?? 0;
  } catch {
    return 0;
  }
}

export function prettyJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2) ?? "";
  } catch {
    return String(value);
  }
}

export function blockLength(block: JsonRecord): number {
  switch (block.type) {
    case "text":
      return lengthOf(block.text);
    case "thinking":
      return lengthOf(block.thinking);
    case "toolCall":
      return lengthOf(block.name) + jsonLength(block.arguments);
    default:
      return block.type === "image" ? IMAGE_CHARACTERS : 0;
  }
}

export function contentLength(content: unknown): number {
  if (typeof content === "string") return content.length;
  return blocksOf(content).reduce((sum, block) => sum + blockLength(block), 0);
}

function blockText(block: JsonRecord): string | undefined {
  switch (block.type) {
    case "text":
      return typeof block.text === "string" ? block.text : undefined;
    case "thinking":
      return typeof block.thinking === "string" ? block.thinking : undefined;
    case "image":
      return `[image${block.mimeType ? ` (${String(block.mimeType)})` : ""}]`;
    case "toolCall":
      return `${text(block.name) || "tool"}(${prettyJson(block.arguments ?? {})})`;
    default:
      return undefined;
  }
}

export function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return content === null || content === undefined ? "" : prettyJson(content);
  return blocksOf(content)
    .flatMap((block) => blockText(block) ?? [])
    .join("\n\n");
}

/** The start and the end of a long text, with a note of what is missing between them. */
export function clipMiddle(value: string, max: number): string {
  if (value.length <= max) return value;
  const tail = Math.floor(max / 4);
  const head = max - tail;
  const omitted = value.length - max;
  return `${value.slice(0, head)}\n… ${omitted} characters omitted …\n${value.slice(-tail)}`;
}

function clipLine(value: string, max: number): string {
  // Twice the length leaves room for the white space that goes.
  const line = value
    .slice(0, max * 2 + 16)
    .replace(/[\x00-\x20\xa0]+/g, " ")
    .replace(/^ | $/g, "");
  return line.length < max ? line : `${line.slice(0, max - 1)}…`;
}

/** What a message begins with: its text or the first tool it calls, and its thinking when there is neither. */
export function preview(content: unknown, max = 120): string {
  if (typeof content === "string") return clipLine(content, max);
  const blocks = blocksOf(content);
  for (const block of blocks) {
    const line = block.type === "text" ? clipLine(text(block.text), max) : "";
    if (line) return line;
    if (block.type === "toolCall" && typeof block.name === "string") return `tool:${block.name}`;
  }
  const thinking = blocks.filter(({ type }) => type === "thinking");
  return thinking.map((block) => clipLine(text(block.thinking), max)).find(Boolean) ?? "";
}

/** When an entry was made. Messages carry their own time, which needs no parsing. */
export function entryTime(entry: SessionEntry): number {
  const own = entry.type === "message" && "timestamp" in entry.message ? entry.message.timestamp : undefined;
  if (typeof own === "number") return own;
  const time = Date.parse(entry.timestamp);
  return Number.isFinite(time) ? time : Date.now();
}
