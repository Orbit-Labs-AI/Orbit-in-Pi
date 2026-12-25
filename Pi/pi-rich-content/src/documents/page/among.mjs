/** As much of a line as somebody needs to find it, and as far up as one says something about what stands below. */
const MAX_LABEL = 60;
const MAX_LINES = 40;
const BULLETS = /^[\s•◦▪▸▌·›☐☑│]+/;
const ENDINGS = { one: "st", two: "nd", few: "rd" };

const squeeze = (words) => words.replace(/\s+/g, "");
const times = (part, whole) => whole.split(part).length - 1;
const tidy = (words) => words.replace(/\s+/g, " ").replace(BULLETS, "").trim().replace(/[“”]/g, '"');

/**
 * What tells a passage from others that read the same, in words a person can follow: the line it is a part of, the nearest
 * line above that stands there only once, or else its number. Nothing when there is no other. `words` has the lines around
 * it, and `text` all it could be mistaken in, if that is more. Both places are counted in letters: spaces come and go.
 */
export function among(words, from, passage, text = squeeze(words), at = from) {
  const own = squeeze(passage);
  // A row of a table whose cells have several lines is copied whole, and may have moved the place behind the passage.
  const start = text.lastIndexOf(own, at);
  if (!own || start < 0) return undefined;
  const earlier = times(own, text.slice(0, start));
  const later = times(own, text.slice(start + own.length));
  if (!earlier && !later) return undefined;
  const lines = words.split("\n").map((line) => ({ line, letters: squeeze(line).length }));
  let index = 0;
  let left = from - at + start;
  while (index < lines.length - 1 && left >= lines[index].letters) left -= lines[index++].letters;
  const { letters, line } = lines[index];
  if (own.length < letters && left + own.length <= letters && own.length <= MAX_LABEL) {
    const room = Math.max(10, (MAX_LABEL - own.length) >> 1);
    const characters = [...line];
    const placeOf = (count) => characters.findIndex((character) => /\S/.test(character) && count-- === 0);
    const [first, last] = [placeOf(left) - room, placeOf(left + own.length - 1) + 1 + room];
    const label = characters.slice(Math.max(0, first), last).join("");
    if (times(own, squeeze(label)) === 1 && times(squeeze(label), text) === 1)
      return `in “${first > 0 ? "…" : ""}${tidy(label)}${last < characters.length ? "…" : ""}”`;
  }
  let place = start - left;
  const previous = earlier ? text.lastIndexOf(own, start - own.length) + own.length : 0;
  for (const above of lines.slice(Math.max(0, index - MAX_LINES), index).reverse()) {
    place -= above.letters;
    if (place < previous) break;
    const label = [...tidy(above.line)].slice(-MAX_LABEL).join("");
    if (/[\p{L}\p{N}]/u.test(label) && times(squeeze(label), text) === 1) return `after “${label}”`;
  }
  const nth = earlier + 1;
  const ending = ENDINGS[new Intl.PluralRules("en", { type: "ordinal" }).select(nth)] ?? "th";
  return `the ${nth}${ending} of ${nth + later} such passages`;
}
