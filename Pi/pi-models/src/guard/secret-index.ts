import { LONG, SHORT } from "./secrets.ts";

const PIECE = 8;
const STEP = LONG - PIECE + 1;
const MARKS = 1 << 18;

interface Hit {
  readonly start: number;
  readonly end: number;
  readonly slot: string;
}

/** A number below MARKS for the PIECE of a text at a position. */
function mark(text: string, at: number): number {
  return (
    (text.charCodeAt(at) ^
      (text.charCodeAt(at + 1) << 4) ^
      (text.charCodeAt(at + 3) << 7) ^
      (text.charCodeAt(at + 5) << 10) ^
      (text.charCodeAt(at + 7) << 12)) &
    (MARKS - 1)
  );
}

/**
 * Replaces any number of secrets in one pass over a text: each token refresh adds two, and a search for each of them
 * took half a second for a large result after some days. Wherever a long secret lies, one of its first STEP pieces starts
 * at a multiple of STEP, so only those places are looked at.
 */
export class SecretIndex {
  readonly #marks = new Uint8Array(MARKS);
  readonly #pieces = new Map<string, { readonly secret: string; readonly offset: number; readonly slot: string }[]>();
  readonly #standalone = new Map<string, string>();
  #words: RegExp | undefined;

  get empty(): boolean {
    return !this.#pieces.size && !this.#standalone.size;
  }

  add(secret: string, slot: string, standalone: boolean): void {
    if (standalone) {
      this.#standalone.set(secret, slot);
      this.#words = undefined;
      return;
    }
    for (let offset = 0; offset < STEP; offset++) {
      const piece = secret.slice(offset, offset + PIECE);
      const known = this.#pieces.get(piece);
      if (known) known.push({ secret, offset, slot });
      else this.#pieces.set(piece, [{ secret, offset, slot }]);
      this.#marks[mark(secret, offset)] = 1;
    }
  }

  holdsAny(text: string): boolean {
    return this.#find(text).length > 0;
  }

  redact(text: string): string {
    const hits = this.#find(text);
    if (!hits.length) return text;
    hits.sort((a, b) => a.start - b.start || b.end - a.end);
    let from = 0;
    let result = "";
    for (const { start, end, slot } of hits) {
      if (start >= from) result += `${text.slice(from, start)}[redacted: ${slot} credential]`;
      from = Math.max(from, end);
    }
    return result + text.slice(from);
  }

  /** All before any is replaced: a marker could make a new word boundary or another hit. */
  #find(text: string): Hit[] {
    const hits: Hit[] = [];
    if (text.length < SHORT) return hits;
    if (this.#pieces.size) {
      for (let at = 0; at + PIECE <= text.length; at += STEP) {
        if (this.#marks[mark(text, at)] === 0) continue;
        for (const { secret, offset, slot } of this.#pieces.get(text.slice(at, at + PIECE)) ?? []) {
          const start = at - offset;
          if (start >= 0 && text.startsWith(secret, start)) hits.push({ start, end: start + secret.length, slot });
        }
      }
    }
    if (this.#standalone.size) {
      for (const { 0: secret, index: start } of text.matchAll(this.#standaloneWords()))
        hits.push({ start, end: start + secret.length, slot: this.#standalone.get(secret) ?? "" });
    }
    return hits;
  }

  #standaloneWords(): RegExp {
    this.#words ??= new RegExp(
      `(?<![\\p{L}\\p{M}\\p{N}_])(?:${[...this.#standalone.keys()]
        .sort((a, b) => b.length - a.length)
        .map((secret) => secret.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join("|")})(?![\\p{L}\\p{M}\\p{N}_])`,
      "gu",
    );
    return this.#words;
  }
}
