import type { Socket } from "node:net";
import { isAbsolute } from "node:path";
import type { TuiMouseEvent } from "@earendil-works/pi-tui";
import type { ArtifactReport } from "../artifacts/report.ts";
import type { PassagePlace } from "../browser/page-replies.ts";
import { validSpot } from "../documents/spot.ts";
import { isRecord } from "../kit/json.ts";
import { pageReplyFrom, type PageReply } from "../replies/page-quotes.ts";
import type { WaitingReply } from "../replies/reply.ts";
import type { Display, Placement } from "../viewer/display.ts";
import type { MediaItem, PageItem } from "../viewer/media.ts";

const VERSION = 2;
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
  readonly keys: {
    readonly viewer: string;
    readonly place: string;
    readonly select: string;
    readonly reply: string;
    readonly aside: string;
  };
  /** Whether the bar for answers comes beside a selection. */
  readonly bar: boolean;
  readonly appearance: "dark" | "light";
  readonly colors: Record<(typeof COLORS)[number], string>;
  readonly cell: { widthPx: number; heightPx: number };
}

export interface RunningDisplay {
  control?(message: ScreenCommand): void | Promise<void>;
  readonly display: Display;
  update(settings: Preferences): void;
  redraw(): void;
  stop(): void;
}

export interface Position {
  readonly index: number;
  readonly count: number;
}

export interface Dimensions {
  readonly columns: number;
  readonly rows: number;
}

export type Loan = { type: "terminal"; tty: string } & Dimensions;
type FromPane = Loan | ({ type: "resize" } & Dimensions) | { type: "ended" };

export type Screen = (
  | Loan
  | (Dimensions & {
      type: "dock";
      placement: Placement;
      canDock: boolean;
      kitty: boolean;
    })
) & { focused: boolean };

type ScreenCommand =
  | { type: "screen"; screen: Screen; wait?: boolean }
  | ({ type: "resize" } & Dimensions)
  | { type: "focus"; focused: boolean }
  /** With `exit` the key that ends Pi: the viewer answers whether something on show takes it instead. */
  | { type: "input"; data: string; exit?: boolean }
  | { type: "mouse"; event: TuiMouseEvent }
  | { type: "cleared" };

export type Output =
  | { type: "rows"; changed: readonly [number, string][]; length: number; holdsEscape: boolean }
  | { type: "draw"; text: string }
  | { type: "keyboard"; focused: boolean }
  | { type: "exit"; taken: boolean }
  | { type: "full" | "mounted" };

export type ToViewer =
  | ScreenCommand
  | { type: "configure"; preferences: Preferences }
  | { type: "warm"; generated: boolean }
  | { type: "visibility"; shown: boolean; wait?: boolean; temporary?: boolean }
  | ({ type: "show"; item: MediaItem; passage?: PassagePlace | undefined; spot?: unknown } & Position)
  | ({ type: "present"; item: PageItem; id: number; picture: boolean } & Position)
  | ({ type: "position" } & Position)
  | { type: "notice"; text: string }
  /** The passages of pages that wait at the prompt. */
  | { type: "marks"; quotes: readonly WaitingReply[] }
  | { type: "ping" | "quit" };

export type ToChat =
  | Output
  | { type: "ready" | "pong" | "closed" | "focusChat" | "focusViewer" | "toggle" | "move" }
  | { type: "select"; index: number }
  | { type: "send"; text: string; title: string }
  | { type: "copy"; text: string }
  | { type: "spot"; file: string; spot: unknown }
  | { type: "quote"; quote: PageReply; aside: boolean }
  /** A comment that is not saved yet, or none any more. */
  | { type: "writing"; page: string; quote?: PageReply }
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
    [keys.viewer, keys.place, keys.select, keys.reply, keys.aside].every((key) => typeof key === "string") &&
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

function dimensions({ columns, rows }: Record<string, unknown>): boolean {
  return [columns, rows].every((size) => number(size) && Number(size) > 0 && Number(size) <= 65535);
}

function terminal(value: Record<string, unknown>): boolean {
  return typeof value.tty === "string" && /^\/dev\/(?:ttys?[a-z0-9]+|pts\/\d+)$/i.test(value.tty) && dimensions(value);
}

function paneMessage(value: unknown): value is FromPane {
  if (!isRecord(value)) return false;
  return (
    value.type === "ended" ||
    (value.type === "terminal" && terminal(value)) ||
    (value.type === "resize" && dimensions(value))
  );
}

export function fromPane(value: unknown): FromPane | undefined {
  return paneMessage(value) ? value : undefined;
}

function mouse(event: unknown): boolean {
  if (!isRecord(event)) return false;
  return (
    typeof event.type === "string" &&
    ["press", "release", "move", "drag", "click", "wheel"].includes(event.type) &&
    typeof event.button === "string" &&
    ["left", "middle", "right", "none"].includes(event.button) &&
    [event.x, event.y, event.width, event.height, event.screenX, event.screenY].every(Number.isSafeInteger) &&
    [event.shift, event.alt, event.ctrl].every((v) => typeof v === "boolean") &&
    [event.wheelDelta, event.clickCount].every((v) => v === undefined || Number.isFinite(v))
  );
}

export function toViewer(value: unknown): ToViewer | undefined {
  if (!isRecord(value)) return;
  if (value.type !== "marks") return viewerCommand(value) ? value : undefined;
  if (!Array.isArray(value.quotes)) return;
  const quotes: WaitingReply[] = [];
  for (const entry of value.quotes) {
    const quote = pageReplyFrom(entry);
    if (!quote?.id || quote.remove) return;
    quotes.push({ id: quote.id, passages: quote.passages, comment: quote.comment });
  }
  return { ...value, type: "marks", quotes };
}

function viewerCommand(value: unknown): value is ToViewer {
  if (!isRecord(value)) return false;
  switch (value.type) {
    case "screen": {
      const screen = value.screen;
      return (
        isRecord(screen) &&
        typeof screen.focused === "boolean" &&
        ((screen.type === "terminal" && terminal(screen)) ||
          (screen.type === "dock" &&
            dimensions(screen) &&
            (screen.placement === "side" || screen.placement === "full") &&
            typeof screen.canDock === "boolean" &&
            typeof screen.kitty === "boolean"))
      );
    }
    case "focus":
      return typeof value.focused === "boolean";
    case "input":
      return typeof value.data === "string" && (value.exit === undefined || typeof value.exit === "boolean");
    case "mouse":
      return mouse(value.event);
    case "cleared":
      return true;
    case "resize":
      return dimensions(value);
    case "quit":
    case "ping":
      return true;
    case "configure":
      return config(value.preferences);
    case "warm":
      return typeof value.generated === "boolean";
    case "visibility":
      return (
        typeof value.shown === "boolean" &&
        (value.temporary === undefined || typeof value.temporary === "boolean") &&
        (value.wait === undefined || typeof value.wait === "boolean")
      );
    case "notice":
      return typeof value.text === "string";
    case "position":
    case "show":
    case "present":
      if (!number(value.count) || !number(value.index) || Number(value.index) >= Number(value.count)) return false;
      if (value.type === "position") return true;
      return (
        item(value.item) &&
        (value.spot === undefined || validSpot(value.spot)) &&
        (value.passage === undefined ||
          (isRecord(value.passage) && typeof value.passage.text === "string" && optional(value.passage.anchor))) &&
        (value.type === "show" ||
          (value.item.kind === "page" && number(value.id) && typeof value.picture === "boolean"))
      );
    default:
      return false;
  }
}

export function toChat(value: unknown): ToChat | undefined {
  if (!isRecord(value)) return;
  if (value.type === "writing" && value.quote === undefined && typeof value.page === "string")
    return { type: "writing", page: value.page };
  if (value.type !== "quote" && value.type !== "writing") return chatCommand(value) ? value : undefined;
  const quote = pageReplyFrom(value.quote);
  if (value.type === "writing")
    return quote && typeof value.page === "string" ? { type: "writing", page: value.page, quote } : undefined;
  if (!quote || typeof value.aside !== "boolean" || (value.aside && quote.id !== undefined)) return;
  return { ...value, type: "quote", quote, aside: value.aside };
}

function chatCommand(value: unknown): value is ToChat {
  if (!isRecord(value)) return false;
  switch (value.type) {
    case "draw":
      return typeof value.text === "string" && /^(?:\x1b\[\?2026h)?\x1b_G/.test(value.text);
    case "rows":
      return (
        number(value.length) &&
        Number(value.length) <= 65535 &&
        typeof value.holdsEscape === "boolean" &&
        Array.isArray(value.changed) &&
        value.changed.every(
          (pair) =>
            Array.isArray(pair) &&
            pair.length === 2 &&
            number(pair[0]) &&
            pair[0] < Number(value.length) &&
            typeof pair[1] === "string",
        )
      );
    case "keyboard":
      return typeof value.focused === "boolean";
    case "exit":
      return typeof value.taken === "boolean";
    case "full":
    case "mounted":
    case "ready":
    case "pong":
    case "closed":
    case "focusChat":
    case "focusViewer":
    case "move":
    case "toggle":
      return true;
    case "select":
      return number(value.index) || value.index === -1;
    case "spot":
      return path(value.file) && validSpot(value.spot);
    case "send":
      return typeof value.text === "string" && value.text.length <= 32_000 && typeof value.title === "string";
    case "copy":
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
export function receive<T>(
  socket: Socket,
  parse: (value: unknown) => T | undefined,
  deliver: (value: T) => void,
): void {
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
      const message = isRecord(value) && value.v === VERSION ? parse(value) : undefined;
      if (message === undefined) {
        socket.destroy();
        return;
      }
      deliver(message);
      start = end + 1;
    }
  });
}
