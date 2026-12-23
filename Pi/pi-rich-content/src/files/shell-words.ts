const WORD = /\s*(?:((?:[^\s"'\\]|\\.|"(?:[^"\\]|\\.)*"|'[^']*')+)|$)/gsy;
const QUOTED = /\\(.)|"((?:[^"\\]|\\.)*)"|'([^']*)'/gs;

const unquoted = (_all: string, escaped?: string, double?: string, single?: string): string =>
  escaped ?? double?.replace(/\\(.)/gs, "$1") ?? single ?? "";

/** Splits a line as a shell does: quotes and backslashes only, nothing is expanded. Undefined for unbalanced quotes. */
export function shellWords(line: string): string[] | undefined {
  const words: string[] = [];
  WORD.lastIndex = 0;
  let match = WORD.exec(line);
  for (; match?.[1] !== undefined; match = WORD.exec(line)) words.push(match[1].replace(QUOTED, unquoted));
  // No match before the end: a quote or a backslash has no partner.
  return match && words.length ? words : undefined;
}
