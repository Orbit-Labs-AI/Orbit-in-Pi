export function utf8Bytes(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

/** UTF-8 bytes of one code point given as a 1- or 2-unit string; a lone surrogate encodes as U+FFFD (3 bytes). */
function codePointBytes(char: string): number {
  if (char.length === 2) return 4;
  const unit = char.charCodeAt(0);
  if (unit <= 0x7f) return 1;
  return unit <= 0x7ff ? 2 : 3;
}

/** The code point (pair or single unit) that ends just before `end`. */
function codePointBefore(text: string, end: number): string {
  const low = text.charCodeAt(end - 1);
  const high = end >= 2 ? text.charCodeAt(end - 2) : 0;
  const paired = low >= 0xdc00 && low <= 0xdfff && high >= 0xd800 && high <= 0xdbff;
  return text.slice(paired ? end - 2 : end - 1, end);
}

/** The longest prefix of `text` whose UTF-8 encoding is at most `maxBytes`, never splitting a character. */
export function sliceUtf8Prefix(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || text.length === 0) return "";
  if (utf8Bytes(text) <= maxBytes) return text;
  let bytes = 0;
  let end = 0;
  // String iteration yields whole surrogate pairs and lone surrogates as single units.
  for (const char of text) {
    bytes += codePointBytes(char);
    if (bytes > maxBytes) break;
    end += char.length;
  }
  return text.slice(0, end);
}

/** The longest suffix of `text` whose UTF-8 encoding is at most `maxBytes`, never splitting a character. */
export function sliceUtf8Suffix(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || text.length === 0) return "";
  if (utf8Bytes(text) <= maxBytes) return text;
  let bytes = 0;
  let start = text.length;
  while (start > 0) {
    const char = codePointBefore(text, start);
    bytes += codePointBytes(char);
    if (bytes > maxBytes) break;
    start -= char.length;
  }
  return text.slice(start);
}

/** `head` up to its last line break, when that costs at most 15% of it. */
export function toLineEnd(head: string): string {
  const at = head.lastIndexOf("\n");
  return at >= Math.floor(head.length * 0.85) ? head.slice(0, at) : head;
}

/** `tail` from its first line break on, when that costs at most 15% of it. */
export function fromLineStart(tail: string): string {
  const at = tail.indexOf("\n");
  return at >= 0 && at <= Math.floor(tail.length * 0.15) ? tail.slice(at + 1) : tail;
}
