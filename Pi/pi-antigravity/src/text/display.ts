import { plainText } from "../kit/text.ts";
import { plainObject } from "../values.ts";
import { redactSecrets } from "./redact.ts";

/** A text is kept as its head and tail, and all texts of an event together stay within a limit: a session file holds them. */
const MAX_TEXT = 16 * 1024;
const HEAD = 12 * 1024;
const TAIL = 4 * 1024;
const MAX_EVENT = 128 * 1024;
const MAX_ITEMS = 500;
const MAX_DEPTH = 8;
const CUT = "[…]";

class Budget {
  #left = MAX_EVENT;

  take(text: string): string {
    if (this.#left <= 0) return text && CUT;
    const kept = text.slice(0, this.#left);
    const missing = text.length - kept.length;
    this.#left -= kept.length;
    return missing ? `${kept}\n… ${missing} characters not kept …` : kept;
  }
}

function keptText(raw: string): string {
  const text = redactSecrets(plainText(raw));
  if (text.length <= MAX_TEXT) return text;
  return `${text.slice(0, HEAD)}\n… ${text.length - HEAD - TAIL} characters not kept …\n${text.slice(-TAIL)}`;
}

/** Without terminal control or secrets, and shortened, so that no output lands in the session file by the megabyte. */
export function displaySafe<T>(value: T, depth = 0, budget = new Budget()): T {
  if (typeof value === "string") return budget.take(keptText(value)) as T;
  if (value === null || typeof value !== "object") return value;
  if (depth > MAX_DEPTH) return CUT as T;
  if (Array.isArray(value)) return value.slice(0, MAX_ITEMS).map((item) => displaySafe(item, depth + 1, budget)) as T;
  const isMedia = typeof plainObject(value)?.mimeType === "string";
  // Of a picture or a file only the size is ever shown.
  const fields = Object.entries(value).map(([name, item]) =>
    isMedia && (name === "data" || name === "blob") && typeof item === "string"
      ? ["bytes", Buffer.byteLength(item, "base64")]
      : [name, displaySafe(item, depth + 1, budget)],
  );
  return Object.fromEntries(fields) as T;
}
