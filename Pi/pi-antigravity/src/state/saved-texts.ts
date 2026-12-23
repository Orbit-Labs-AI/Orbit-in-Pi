import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { errorMessage } from "../kit/text.ts";
import { fromLineStart, sliceUtf8Prefix, sliceUtf8Suffix, toLineEnd, utf8Bytes } from "../text/utf8.ts";
import { stateWritesBlocked } from "./files.ts";
import { savedTextsDir } from "./paths.ts";

const KEPT_MS = 24 * 60 * 60 * 1000;
const HEAD_RATIO = 0.6;
/** With less room than this for head and tail, only the note about the file is shown. */
const MIN_PREVIEW_BYTES = 64;

export function sweepSavedTexts(folder: string = savedTextsDir(), maxAgeMs: number = KEPT_MS, now = Date.now()): void {
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return;
  }
  for (const name of names.filter((file) => file.endsWith(".txt"))) {
    const file = join(folder, name);
    try {
      const stat = lstatSync(file);
      if (stat.isFile() && now - stat.mtimeMs > maxAgeMs) unlinkSync(file);
    } catch {
      // Another Pi removed it first.
    }
  }
}

/** A line in the text that names a file is never trusted: a forged one would point the model at any file. */
export function saveText(
  text: string,
  id: string,
  folder: string = savedTextsDir(),
): { path?: string; error?: string } {
  if (stateWritesBlocked()) return { error: "Pi Antigravity was uninstalled in this Pi session." };
  const name = id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64) || "text";
  const path = join(folder, `${name}-${randomBytes(4).toString("hex")}.txt`);
  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(path, text, { mode: 0o600, flag: "wx" });
    return { path };
  } catch (error) {
    return { error: errorMessage(error) };
  }
}

/** The text within `budget` bytes: head and tail around a note that says where all of it is and how to read on. */
export function shortenText(
  text: string,
  budget: number,
  options: { id: string; folder?: string },
): { text: string; path?: string } {
  const { path, error } = saveText(text, options.id, options.folder);
  const total = utf8Bytes(text);
  const lines = text.split("\n").length;
  const pointer = `[Pi Antigravity] Full text (${total} UTF-8 bytes, ${lines} lines) saved to: ${path ?? `(not saved: ${error ?? "unknown error"})`}`;
  const howToRead = path
    ? [
        `Read on with: \`const s = await tools.read({ path: ${JSON.stringify(path)}, offset: 1, limit: 500 }); return s.slice(0, 40000);\``,
        ...(lines <= 5
          ? ["Its lines are very long (such as minified JSON): slice the text in JS instead of reading by lines."]
          : []),
      ]
    : [];
  const footer = ["---", pointer, ...howToRead].join("\n");
  const gap = (omitted: number): string => `\n\n... [${omitted} of ${total} UTF-8 bytes left out here] ...\n\n`;
  const shown = (part: string): { text: string; path?: string } => ({ text: part, ...(path ? { path } : {}) });
  const room = budget - utf8Bytes(footer) - utf8Bytes(gap(total)) - 2;
  if (room >= MIN_PREVIEW_BYTES) {
    const headRoom = Math.floor(room * HEAD_RATIO);
    const head = toLineEnd(sliceUtf8Prefix(text, headRoom));
    const tail = fromLineStart(sliceUtf8Suffix(text, room - headRoom));
    return shown(`${head}${gap(total - utf8Bytes(head) - utf8Bytes(tail))}${tail}\n\n${footer}`);
  }
  if (budget <= 0) return shown(pointer);
  return shown(utf8Bytes(footer) <= budget ? footer : sliceUtf8Prefix(pointer, budget));
}
