import { createHash } from "node:crypto";
import { appendFileSync, closeSync, fstatSync, mkdirSync, openSync, readSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { canReuseTranslation, configPath, SYSTEM_PROMPT } from "./core.mjs";
import { LITERAL_RULES_VERSION } from "./literals.mjs";

// Changing the prompt or scanner invalidates reuse; the selected model and optional suffix do not.
export const CONTRACT = createHash("sha256")
  .update(LITERAL_RULES_VERSION + "\n" + SYSTEM_PROMPT)
  .digest("hex");
export const historyPath = () => join(dirname(configPath()), "history", "input.jsonl");
const promptKey = (text) =>
  createHash("sha256")
    .update(CONTRACT + "\n" + text)
    .digest("hex");
// A bounded tail keeps lookups independent of total history size.
export const CACHE_WINDOW = 8 * 1024 * 1024;

function tail(path, window) {
  const fd = openSync(path, "r");
  try {
    const { size } = fstatSync(fd),
      start = Math.max(0, size - window),
      bytes = Buffer.alloc(size - start);
    for (let at = 0, read; at < bytes.length && (read = readSync(fd, bytes, at, bytes.length - at, start + at)) > 0;)
      at += read;
    const text = bytes.toString("utf8");
    return start ? text.slice(text.indexOf("\n") + 1) : text;
  } finally {
    closeSync(fd);
  }
}

export function readRecords(path, window = Infinity) {
  let text;
  try {
    text = tail(path, window);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  return text
    .split("\n")
    .filter(Boolean)
    .flatMap((line) => {
      try {
        const record = JSON.parse(line);
        return record && typeof record === "object" && !Array.isArray(record) ? [record] : [];
      } catch {
        return [];
      } // Tolerate torn appends and non-record JSON without rewriting history.
    });
}

export function appendRecord(path, data) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  // Leading newline isolates the next record even after a torn final append.
  const line = "\n" + JSON.stringify(data) + "\n";
  appendFileSync(path, line, { encoding: "utf8", mode: 0o600, flush: true });
  return Buffer.byteLength(line);
}

export function createHistory(path) {
  const values = new Map();
  let stamp,
    ino,
    size = 0,
    loaded = false;
  const valid = (data) =>
    data &&
    data.status === "translated" &&
    typeof data.original === "string" &&
    typeof data.translated === "string" &&
    data.translated.trim() &&
    (!data.contract || data.contract === CONTRACT);
  const stat = () => {
    try {
      const s = statSync(path);
      return { stamp: `${s.ino}:${s.size}:${s.mtimeMs}`, ino: s.ino, size: s.size };
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
      return { size: 0 };
    }
  };
  const refresh = () => {
    if (!path) return;
    const next = stat();
    if (loaded && next.stamp === stamp) return;
    values.clear();
    for (const data of readRecords(path, CACHE_WINDOW)) {
      if (data.contract === CONTRACT && valid(data)) values.set(promptKey(data.original), data);
    }
    ({ stamp, ino, size } = next);
    loaded = true;
  };
  return {
    get(text) {
      refresh();
      return values.get(promptKey(text));
    },
    put(data) {
      if (!valid(data)) return;
      refresh();
      const key = promptKey(data.original);
      const previous = values.get(key);
      if (previous && canReuseTranslation(data.original, previous.translated)) return;
      const record = { ...data, contract: CONTRACT, key };
      if (path) {
        const written = appendRecord(path, record),
          next = stat();
        // Only this append changed the file: no reload. Another writer's still causes one.
        if (next.size === size + written && (!stamp || next.ino === ino)) {
          stamp = next.stamp;
          ino = next.ino;
          size = next.size;
        }
      }
      values.set(key, record);
    },
  };
}

// Treat a read failure as a miss. An unavailable cache must not block submission.
export function optionalHistory(history, warn = () => {}) {
  if (!history) return history;
  let warned = false;
  const safe =
    (run) =>
    (...args) => {
      try {
        return run(...args);
      } catch (error) {
        if (!warned) {
          warned = true;
          try {
            warn(error);
          } catch {
            /* Reporting is best effort too. */
          }
        }
      }
    };
  return { get: safe(history.get), put: safe(history.put) };
}
