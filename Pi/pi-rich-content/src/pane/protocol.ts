import type { Socket } from "node:net";
import { isAbsolute } from "node:path";
import type { ArtifactReport } from "../artifacts/report.ts";
import type { PassagePlace } from "../browser/page-replies.ts";
import { isRecord } from "../kit/json.ts";
import { quoteFrom, type Quote, type WaitingQuote } from "../replies/quote.ts";
import type { Display } from "../viewer/display.ts";
import type { MediaItem, PageItem } from "../viewer/media.ts";

const VERSION = 1;
/** A gallery stays with Pi. A disk picture crosses as a path, not its bytes. */
const FRAME_LIMIT = 90 * 1024 * 1024;
const COLORS = ["text", "accent", "dim", "muted", "borderMuted", "warning", "selectedBg", "toolPendingBg"] as const;

export interface Preferences {
  readonly cwd: string;
  readonly agentDir: string;
  readonly browser: string;
  readonly online: boolean;
  readonly open: "side" | "full" | "off";
  readonly scale: number;
  readonly keys: { readonly viewer: string; readonly reply: string; readonly aside: string };
  /** Whether the bar for answers comes beside a selection. */
  readonly bar: boolean;
  readonly appearance: "dark" | "light";
  readonly colors: Record<(typeof COLORS)[number], string>;
  readonly cell: { widthPx: number; heightPx: number };
}

export interface RunningDisplay {
  readonly display: Display;
  update(settings: Preferences): void;
  redraw(): void;
  stop(): void;
}

export interface Position {
  readonly index: number;
  readonly count: number;
}

export type ToViewer =
  | { type: "configure"; preferences: Preferences }
  | { type: "warm"; generated: boolean }
  | { type: "visibility"; shown: boolean }
  | ({ type: "show"; item: MediaItem; passage?: PassagePlace | undefined } & Position)
  | ({ type: "present"; item: PageItem; id: number; picture: boolean } & Position)
  | ({ type: "position" } & Position)
  | { type: "notice"; text: string }
  /** The passages of pages that wait at the prompt. */
  | { type: "marks"; quotes: readonly WaitingQuote[] }
  | { type: "ping" | "quit" };

export type ToChat =
  | { type: "ready" | "pong" | "closed" | "focusChat" | "toggle" }
  | { type: "select"; index: number }
  | { type: "send"; text: string; title: string }
  | { type: "quote"; quote: Quote; aside: boolean }
  | { type: "notice"; text: string }
  | { type: "report"; id: number; report: ArtifactReport };

const optional = (value: unknown) => value === undefined || typeof value === "string";
const number = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0;
const path = (value: unknown) => typeof value === "string" && !value.includes("\0") && isAbsolute(value);

function config(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const { cwd, agentDir, bar, browser, keys, online, appearance, colors, cell } = value;
  return (
    path(cwd) &&
    path(agentDir) &&
    (browser === "" || path(browser)) &&
    isRecord(keys) &&
    [keys.viewer, keys.reply, keys.aside].every((key) => typeof key === "string") &&
    typeof online === "boolean" &&
    typeof bar === "boolean" &&
    (value.open === "side" || value.open === "full" || value.open === "off") &&
    typeof value.scale === "number" &&
    value.scale >= 0.75 &&
    value.scale <= 4 &&
    (appearance === "dark" || appearance === "light") &&
    isRecord(colors) &&
    Object.keys(colors).length === COLORS.length &&
    COLORS.every((key) => typeof colors[key] === "string" && /^(?:\x1b\[[0-9;]*m)*$/.test(colors[key])) &&
    isRecord(cell) &&
    number(cell.widthPx) &&
    number(cell.heightPx)
  );
}

function item(value: unknown): value is MediaItem {
  if (!isRecord(value) || typeof value.key !== "string" || typeof value.title !== "string") return false;
  switch (value.kind) {
    case "page":
      return (
        path(value.path) &&
        (value.generated === undefined || typeof value.generated === "boolean") &&
        Array.isArray(value.pictures) &&
        !value.pictures.length
      );
    case "card":
      return path(value.path) && typeof value.detail === "string";
    case "picture":
      return (
        (value.data === undefined
          ? path(value.file) && typeof value.stamp === "string"
          : typeof value.data === "string" && value.file === undefined) &&
        (value.path === undefined || path(value.path)) &&
        typeof value.mimeType === "string" &&
        optional(value.detail) &&
        (value.attached === undefined || typeof value.attached === "boolean")
      );
    case "link":
      return typeof value.href === "string";
    case "diagram":
      return typeof value.source === "string";
    default:
      return false;
  }
}

function report(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const { kept, problems, picture, text, size, place } = value;
  return (
    typeof kept === "boolean" &&
    Array.isArray(problems) &&
    problems.every((entry) => typeof entry === "string") &&
    optional(text) &&
    (picture === undefined || (typeof picture === "string" && /^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(picture))) &&
    (size === undefined ||
      (isRecord(size) &&
        number(size.width) &&
        number(size.height) &&
        number(size.contentWidth) &&
        number(size.contentHeight))) &&
    (place === "side" ||
      place === "full" ||
      place === "window" ||
      place === "waiting" ||
      (isRecord(place) && typeof place.unavailable === "string"))
  );
}

/** A passage of a page; the viewer shows no answers of the chat. */
const quote = (value: unknown): boolean => {
  const kind = quoteFrom(value)?.source.kind;
  return kind === "page" || kind === "document";
};

export function toViewer(value: unknown): value is ToViewer {
  if (!isRecord(value)) return false;
  switch (value.type) {
    case "quit":
    case "ping":
      return true;
    case "configure":
      return config(value.preferences);
    case "warm":
      return typeof value.generated === "boolean";
    case "visibility":
      return typeof value.shown === "boolean";
    case "notice":
      return typeof value.text === "string";
    case "marks":
      return Array.isArray(value.quotes) && value.quotes.every((entry) => quote(entry) && number(entry.id));
    case "position":
    case "show":
    case "present":
      if (!number(value.count) || !number(value.index) || Number(value.index) >= Number(value.count)) return false;
      if (value.type === "position") return true;
      return (
        item(value.item) &&
        (value.passage === undefined ||
          (isRecord(value.passage) && typeof value.passage.text === "string" && optional(value.passage.anchor))) &&
        (value.type === "show" ||
          (value.item.kind === "page" && number(value.id) && typeof value.picture === "boolean"))
      );
    default:
      return false;
  }
}

export function toChat(value: unknown): value is ToChat {
  if (!isRecord(value)) return false;
  switch (value.type) {
    case "ready":
    case "pong":
    case "closed":
    case "focusChat":
    case "toggle":
      return true;
    case "select":
      return number(value.index) || value.index === -1;
    case "send":
      return typeof value.text === "string" && value.text.length <= 32_000 && typeof value.title === "string";
    case "quote":
      return quote(value.quote) && typeof value.aside === "boolean";
    case "notice":
      return typeof value.text === "string";
    case "report":
      return number(value.id) && report(value.report);
    default:
      return false;
  }
}

export function send(socket: Socket, message: ToViewer | ToChat): void {
  if (socket.destroyed) return;
  const frame = JSON.stringify({ v: VERSION, ...message }) + "\n";
  if (socket.writableLength + Buffer.byteLength(frame) > FRAME_LIMIT) socket.destroy();
  else socket.write(frame);
}

/** Fail closed on a malformed frame. Split bytes, including the middle of a UTF-8 character, are normal. */
export function receive<T>(socket: Socket, valid: (value: unknown) => value is T, deliver: (value: T) => void): void {
  const parts: Buffer[] = [];
  let size = 0;
  socket.on("error", () => socket.destroy());
  socket.on("data", (chunk: Buffer) => {
    for (let start = 0; start < chunk.length && !socket.destroyed;) {
      const end = chunk.indexOf(10, start);
      const part = chunk.subarray(start, end < 0 ? chunk.length : end);
      size += part.length;
      if (size > FRAME_LIMIT) {
        socket.destroy();
        return;
      }
      parts.push(part);
      if (end < 0) return;
      let value: unknown;
      try {
        value = JSON.parse(Buffer.concat(parts, size).toString("utf8"));
      } catch {
        socket.destroy();
        return;
      }
      size = parts.length = 0;
      if (!isRecord(value) || value.v !== VERSION || !valid(value)) {
        socket.destroy();
        return;
      }
      deliver(value);
      start = end + 1;
    }
  });
}
