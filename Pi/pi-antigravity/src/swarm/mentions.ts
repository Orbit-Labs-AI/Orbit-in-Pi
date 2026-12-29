const MENTION = /(?<![\p{L}\p{Nd}_-])@(#?[\p{L}\p{Nd}_-]+)/gu;

/** A task names one agent, even when that name also stands for a group in regular messages. */
export const briefRecipient = (text: string): string | undefined => /^@([\p{L}\p{Nd}_-]+)/u.exec(text)?.[1];

/** A message without the names it begins with, for where these stand beside it. */
export const withoutAddress = (text: string): string =>
  text.replace(/^\s*(?:@#?[\p{L}\p{Nd}_-]+[\s,:，：]*)+/u, "") || text;

/** `scale` calls on `scale-1`, `scale-2` and every other member of that group. */
const groupOf = (name: string): string | undefined => /^(.+)-\d+$/.exec(name)?.[1];

/** Whom a message calls on, by AGY's own rules: `@name` in any case, the name of a group, `all`, and channels as they are. */
export function addressees(text: string, names: readonly string[]): string[] {
  const called = [...text.matchAll(MENTION)].flatMap(([, word = ""]) => {
    const wanted = word.toLowerCase();
    if (wanted === "all" || wanted.startsWith("#")) return [wanted];
    return names.filter((name) => [name, groupOf(name)].some((known) => known?.toLowerCase() === wanted));
  });
  return [...new Set(called)];
}
