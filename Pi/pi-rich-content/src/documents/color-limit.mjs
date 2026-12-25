export const MAX_COLORED = 400_000;
export function color(hljs, text, language) {
  if (
    !language ||
    text.length > MAX_COLORED ||
    text.split("\n").some((line) => line.length > 8192) ||
    !hljs.getLanguage(language)
  )
    return;
  return hljs.highlight(text, { language, ignoreIllegals: true }).value;
}
