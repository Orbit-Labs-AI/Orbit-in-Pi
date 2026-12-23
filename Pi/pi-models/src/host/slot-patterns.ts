const PATTERN = /^[A-Za-z0-9*][A-Za-z0-9*._-]{0,63}$/;

export function parseSlotPatterns(text: string): string[] {
  return [...new Set(text.split(/[\s,]+/).filter((item) => PATTERN.test(item)))];
}

/** `*` stands for any text, none included. */
export function matchesSlot(pattern: string, id: string): boolean {
  const [first = "", ...middle] = pattern.split("*");
  const last = middle.pop();
  if (last === undefined) return pattern === id;
  const end = id.length - last.length;
  let from = first.length;
  if (from > end || !id.startsWith(first) || !id.endsWith(last)) return false;
  return middle.every((part) => {
    const at = id.indexOf(part, from);
    from = at + part.length;
    return at >= 0 && from <= end;
  });
}
