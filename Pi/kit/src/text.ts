import { stripVTControlCharacters } from "node:util";

/** What a terminal obeys instead of showing: control characters, line separators and marks that turn text around. */
const CONTROLS = /[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g;

/** Text somebody else chose, such as a file name or a page's error, as one line a terminal can only show. */
export function plainLine(value: string): string {
  return stripVTControlCharacters(value).replace(CONTROLS, " ");
}

/** The same for longer text, which keeps its line breaks and tabs. */
export function plainText(value: string): string {
  return stripVTControlCharacters(value.replace(/\r\n?|[\u2028\u2029]/g, "\n")).replace(CONTROLS, (character) =>
    character === "\n" || character === "\t" ? character : "",
  );
}

export function errorMessage(error: unknown, fallback?: string): string {
  if (error instanceof Error && error.message) return error.message;
  return fallback ?? String(error);
}

export function plural(count: number, noun: string, nouns = `${noun}s`): string {
  return `${count} ${count === 1 ? noun : nouns}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
