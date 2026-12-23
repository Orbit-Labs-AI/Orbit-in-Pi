import type { ImageContent, Message } from "@earendil-works/pi-ai";
import { BACKGROUND_TRANSCRIPT_PREFIX, deliveredPrefixOf } from "../entries.ts";
import { sliceUtf8Prefix, sliceUtf8Suffix, utf8Bytes } from "../text/utf8.ts";
import { asRecord, asString } from "../values.ts";
import { COMPACTION, textOf, type Transcript } from "./messages.ts";

/** The history shares one message with the prompt. */
export const MAX_DIGEST_BYTES = 150_000;
/** AGY 1.6.2 refuses a prompt with more than 30 MB of media. */
export const MAX_HISTORY_IMAGES = 10;
const MAX_IMAGE_CHARS = 10_000_000;

export const DIGEST_PREAMBLE =
  "[Pi session continuity context from prior turns or another profile/provider. Use for continuity only; do not repeat already completed actions.]";
const SEPARATOR = "\n\n";
const TRUNCATED = "[earlier history truncated]";
const CLIPPED = "\n…[clipped]…\n";
const IMAGE_LEFT_OUT = `[image not sent: only the newest ${MAX_HISTORY_IMAGES}, up to 10 MB, go along]`;

/** How many characters are kept of a tool call's arguments, and of the head and the tail of its result. */
interface Detail {
  readonly args: number;
  readonly head: number;
  readonly tail: number;
}

const RECENT: Detail = { args: 2_000, head: 6_000, tail: 2_000 };
const OLDER: Detail = { args: 200, head: 800, tail: 300 };
const ALL: Detail = { args: Number.POSITIVE_INFINITY, head: Number.POSITIVE_INFINITY, tail: 0 };
/** The newest entries are kept in more detail, up to this many bytes. */
const RECENT_BYTES = 90_000;
/** With less room than this, an entry is left out instead of cut. */
const MIN_CLIPPED_BYTES = 80;

type ImageNote = (image: ImageContent) => string;

export interface PiHistory {
  readonly text: string;
  readonly images: readonly ImageContent[];
  /** All of the text, when `text` is shortened. */
  readonly whole?: string;
}

export const NO_HISTORY: PiHistory = { text: "", images: [] };

function imagesOf(message: Message | undefined): ImageContent[] {
  if ((message?.role !== "user" && message?.role !== "toolResult") || typeof message.content === "string") return [];
  return message.content.filter((block) => block.type === "image");
}

/** Whether a stretch of the transcript holds anything a conversation of this provider has not seen. */
export function hasUnsyncedHistory(messages: Transcript, start: number, end: number, provider: string): boolean {
  return messages.slice(Math.max(0, start), end).some((message) => {
    if (message.role === "assistant") return message.provider !== provider;
    if (message.role !== "user") return message.role === "toolResult";
    const text = textOf(message.content).trim();
    return deliveredPrefixOf(text) === undefined && (text !== "" || imagesOf(message).length > 0);
  });
}

function toolCalls(content: unknown, maxArgs: number): string[] {
  return (Array.isArray(content) ? content : []).map(asRecord).flatMap(({ type, name, arguments: args }) => {
    if (type !== "toolCall") return [];
    const json = JSON.stringify(args ?? {});
    const shown = json.length > maxArgs ? `${json.slice(0, maxArgs)}…` : json;
    return [`[tool call: ${asString(name) ?? "?"}(${shown})]`];
  });
}

function shortened(text: string, { head, tail }: Detail): string {
  const missing = text.length - head - tail;
  return missing > 0 ? `${text.slice(0, head)}\n[${missing} chars elided]\n${text.slice(-tail)}` : text;
}

function entryOf(
  message: Message,
  skipProvider: string | undefined,
  detail: Detail,
  note: ImageNote,
): string | undefined {
  if (message.role === "system") return undefined;
  const text = textOf(message.content).trim();
  const lines = (...parts: string[]): string => parts.filter(Boolean).join("\n");
  const images = imagesOf(message).map(note);
  if (message.role === "toolResult") {
    const body = lines(shortened(text, detail), ...images) || "(no text output)";
    return `[tool result: ${message.toolName}${message.isError ? " (error)" : ""}]\n${body}`;
  }
  if (message.role === "assistant") {
    const body = lines(text, ...toolCalls(message.content, detail.args));
    return body && message.provider !== skipProvider
      ? `[assistant (${message.provider}/${message.model})]\n${body}`
      : undefined;
  }
  if (text.startsWith(BACKGROUND_TRANSCRIPT_PREFIX))
    return `[assistant (antigravity, between turns)]\n${text.slice(BACKGROUND_TRANSCRIPT_PREFIX.length).trim()}`;
  return COMPACTION.test(text) || (!text && !images.length) ? undefined : lines("[user]", text, ...images);
}

/** Head and tail within a budget, the tail the larger part: an answer's end says what came of it. */
function clip(text: string, budget: number): string {
  const room = budget - utf8Bytes(CLIPPED);
  if (utf8Bytes(text) <= budget) return text;
  if (room <= 4) return sliceUtf8Prefix(text, budget);
  const head = Math.max(1, Math.floor(room * 0.4));
  return `${sliceUtf8Prefix(text, head)}${CLIPPED}${sliceUtf8Suffix(text, room - head)}`;
}

/** `entryAt` gets an index and the bytes of the newer entries; the first that does not fit is clipped if it can be. */
function fitEntries(
  count: number,
  entryAt: (index: number, usedBytes: number) => string | undefined,
  budget: number,
): { kept: string[]; isTruncated: boolean; from: number } {
  const kept: string[] = [];
  let used = 0;
  for (let index = count - 1; index >= 0; index--) {
    const entry = entryAt(index, used);
    if (!entry) continue;
    const separator = kept.length ? SEPARATOR.length : 0;
    const size = utf8Bytes(entry) + separator;
    if (used + size <= budget) {
      kept.unshift(entry);
      used += size;
      continue;
    }
    const hasEarlier = Array.from({ length: index }, (_, earlier) => earlier).some((at) => entryAt(at, budget));
    const room = budget - used - separator - (hasEarlier ? TRUNCATED.length + 1 : 0);
    if (room <= 0 || (kept.length && room < MIN_CLIPPED_BYTES)) return { kept, isTruncated: true, from: index + 1 };
    return { kept: [clip(entry, room), ...kept], isTruncated: hasEarlier, from: index };
  }
  return { kept, isTruncated: false, from: 0 };
}

function newestImages(messages: Transcript): ImageContent[] {
  const chosen: ImageContent[] = [];
  let chars = 0;
  for (const image of messages.flatMap(imagesOf).reverse()) {
    chars += image.data.length;
    if (chosen.length === MAX_HISTORY_IMAGES || chars > MAX_IMAGE_CHARS) break;
    chosen.unshift(image);
  }
  return chosen;
}

interface DigestOptions {
  readonly start?: number;
  readonly end: number;
  readonly skipProvider?: string;
  readonly maxBytes?: number;
}

/** From Pi's last summary on, the newest tool calls in more detail; an image that does not go along leaves a note. */
export function buildDigest(
  messages: Transcript,
  { start = 0, end, skipProvider, maxBytes = MAX_DIGEST_BYTES }: DigestOptions,
): PiHistory {
  const range = messages.slice(Math.max(0, start), Math.max(0, end));
  if (!range.length || maxBytes <= 0) return NO_HISTORY;
  const compacted = range.findLastIndex(
    ({ role, content }) => role === "user" && COMPACTION.test(textOf(content).trimStart()),
  );
  const [, said = ""] = /<summary>([\s\S]*)<\/summary>/.exec(textOf(range[compacted]?.content)) ?? [];
  const summary = compacted < 0 ? "" : `[pi compaction summary]\n${said.trim()}`;
  const opening =
    utf8Bytes(summary) <= maxBytes
      ? summary
      : `${sliceUtf8Prefix(summary, Math.max(0, maxBytes - TRUNCATED.length - 1))}\n${TRUNCATED}`;
  const history = range.slice(compacted + 1);
  const budget = Math.max(0, maxBytes - (opening ? utf8Bytes(opening) + SEPARATOR.length : 0));
  const entry = (index: number, detail: Detail, note: ImageNote): string | undefined => {
    const message = history[index];
    return message && entryOf(message, skipProvider, detail, note);
  };
  const fit = (note: ImageNote): ReturnType<typeof fitEntries> =>
    fitEntries(history.length, (index, used) => entry(index, used < RECENT_BYTES ? RECENT : OLDER, note), budget);
  const first = fit(() => IMAGE_LEFT_OUT);
  // The notes of images that go along are shorter than the one for those that do not, so the same messages fit again.
  const images = newestImages(history.slice(first.from));
  const notes = new Map(
    images.map((image, index) => [image, `[image ${index + 1} of the ${images.length} attached to this history]`]),
  );
  const note: ImageNote = (image) => notes.get(image) ?? IMAGE_LEFT_OUT;
  const { kept, isTruncated } = images.length ? fit(note) : first;
  const body = `${isTruncated && kept.length ? `${TRUNCATED}\n` : ""}${kept.join(SEPARATOR)}`;
  const text = [opening, body].filter(Boolean).join(SEPARATOR).trim();
  if (!text) return NO_HISTORY;
  const everything = history.map((_, index) => entry(index, ALL, note));
  const whole = [summary, ...everything].filter(Boolean).join(SEPARATOR).trim();
  return { text: `${DIGEST_PREAMBLE}${SEPARATOR}${text}`, images, ...(whole === text ? {} : { whole }) };
}
