/**
 * A PDF knows only where letters stand. This finds its lines, its paragraphs and their text. A piece has a `text` and,
 * unless that is blank, its `left`, `right`, `top`, `bottom` and `height`, downwards in any unit.
 */

const WIDE = String.raw`\p{Script=Han}\p{Script=Hangul}\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef`;
/** Signs of many languages. In Chinese no blank parts them from the letters beside them. */
const MARKS = "“”‘’…—·";
const CJK = new RegExp(`[${WIDE}]`, "u");
const beside = (blank, flags) =>
  new RegExp(`(?<=[${WIDE}])${blank}(?=[${WIDE}${MARKS}])|(?<=[${MARKS}])${blank}(?=[${WIDE}])`, flags);
const [TOGETHER, APART] = [beside("", "gu"), beside(" ", "gu")];
const WITHOUT_BLANK = beside("", "u");
/** The first word of a line, in Chinese the first letter, with the marks a line break never parts from it. */
const WORD = new RegExp(`^[“‘(（《〈「『【〔]*(?:[${WIDE}]|[^\\s${WIDE}]+)[”’)）》〉」』】〕，。、；：！？…—]*`, "u");
/** What begins an entry of a list, or a chapter. */
const ENTRY = /^(?:[•●○■□◆◇▪‣–]|[（(]?[\d一二三四五六七八九十]{1,3}[)）、.．](?!\d)|第.{1,3}[章节条])/u;
/** An entry of a table of contents: dots, and the page they lead to. */
const LEADER = /(?:[.…·]\s?){2,}[\divxl]+$/i;
/** Fonts have one drawing for these radicals and the letters. NFKC knows the letters of all others. */
const RADICALS = Object.fromEntries(
  "⻄西⻅见⻆角⻉贝⻋车⻓长⻔门⻘青⻙韦⻚页⻛风⻜飞⻝食⻢马⻣骨⻤鬼⻥鱼⻦鸟⻧卤⻨麦⻩黄⻬齐⻮齿⻰龙"
    .match(/../gu)
    .map((pair) => [...pair]),
);

/** Chrome and macOS write many Chinese letters as radicals: they look the same, but nobody finds them. */
export const letters = (text) =>
  text.replace(/[\u2e80-\u2fd5]/g, (radical) => RADICALS[radical] ?? radical.normalize("NFKC"));

/** Where most Chinese letters of a line stand apart, it was only stretched to the edge. */
function tidied(drawn) {
  const text = letters(drawn).replace(/\s+/g, " ").trim();
  const [apart, together] = [APART, TOGETHER].map((pattern) => text.match(pattern)?.length ?? 0);
  return apart > 3 && apart > together ? text.replace(APART, "") : text;
}

const cellsIn = (text) => [...text].reduce((sum, letter) => sum + (CJK.test(letter) ? 2 : 1), 0);
const endsWith = (line, other) => Math.abs(line.right - other.right) < 0.1 * line.height;

/** Pieces at one height that follow one another are a line. */
function linesOf(pieces) {
  const lines = [];
  for (const piece of pieces) {
    const { bottom, height, left, right, text, top } = piece;
    const line = lines.at(-1);
    if (!text.trim()) {
      if (line && text) line.text += " ";
      continue;
    }
    const middle = (top + bottom) / 2;
    const gap = line && middle > line.top && middle < line.bottom ? left - line.right : Infinity;
    // Two Chinese marks, and the letters of LaTeX's name, are set into one another.
    if (gap > -0.6 * line?.height && gap < 3 * height) {
      // A bullet or a number also has room behind it.
      line.isRow ||= gap > 1.2 * height && line.text.length > 4;
      line.pieces.push(piece);
      line.text += (gap > height / 6 ? " " : "") + text;
      line.right = right;
      line.bottom = Math.max(line.bottom, bottom);
    } else lines.push({ bottom, height, isRow: false, left, pieces: [piece], right, text, top });
  }
  for (const line of lines) {
    line.text = tidied(line.text);
    line.isRow ||= LEADER.test(line.text);
    line.isUsual = lines.filter((other) => endsWith(line, other)).length > 2;
  }
  return lines;
}

/**
 * The right edge of a column. A run of justified lines gives its own edge. A stack of short labels or equations
 * can also align on the right, and a list can start with a short heading. In doubt keep their line breaks.
 */
function edgeOf(own, lines) {
  const [first, last] = [own[0], own.at(-1)];
  const longest = own.reduce((one, other) => (other.right > one.right ? other : one));
  if (own.length > 1) {
    const full = own.filter((line) => endsWith(longest, line));
    const narrow = longest.right - longest.left < 20 * longest.height;
    const justified = full.length > 1 && new Set(full.map(({ text }) => cellsIn(text))).size > 1;
    if (full.length === own.length && (narrow || !justified)) return Infinity;
    if (justified) return longest.right;
    if ((narrow && !longest.isUsual) || endsEarly(first, own[1], longest.right)) return Infinity;
  }
  const nextColumn = Math.min(
    ...lines
      .filter(({ bottom, left, top }) => left > longest.right && bottom > first.top && top < last.bottom)
      .map(({ left }) => left),
  );
  const column = lines.filter(
    (line) =>
      line.left < longest.right && line.right < nextColumn && (line.right > longest.right || endsWith(longest, line)),
  );
  const far = Math.max(...column.map(({ right }) => right));
  const usual = column.filter(({ isUsual, right }) => isUsual && right - last.left > 0.7 * (far - last.left));
  return usual.length ? Math.max(...usual.map(({ right }) => right)) : far;
}

/** Whether the page did not end a line, for the first word of the next one had room behind it. */
function endsEarly(line, next, edge) {
  const [word] = WORD.exec(next.text) ?? [next.text];
  const needed = ((next.right - next.left) * cellsIn(CJK.test(word) ? word : word + " ")) / cellsIn(next.text);
  return line.isRow || next.isRow || edge - line.right > needed + line.height / 2;
}

/** Whether a line goes on with the paragraph of these. Behind a full one it may stand as far away as is `usual` here. */
function goesOn(lines, line, isFull, usual) {
  const [first, last] = [lines[0], lines.at(-1)];
  const [gap, indent] = [line.top - last.bottom, line.left - last.left].map((room) => room / last.height);
  if (ENTRY.test(line.text)) return false;
  return (
    line.top > last.top &&
    gap < (isFull ? Math.max(0.75, usual) : 0.75) &&
    Math.abs(line.height - last.height) < 0.15 * last.height &&
    line.left < last.right &&
    line.right > last.left &&
    // A line that begins further to the right than the last one begins a new paragraph. The first one is never far in.
    indent < (isFull && lines.length === 1 && ENTRY.test(first.text) ? 5 : 0.8) &&
    indent > -3.5 &&
    // So does one behind a line that ends early.
    (lines.length === 1 || last.right > first.right - 0.25 * (first.right - first.left))
  );
}

/** The lines of a paragraph as one text. A break stays where the page did not make it, as in a list, a poem or code. */
function joined(lines, edge) {
  return lines
    .map((line, i) => {
      const { text } = line;
      const next = lines[i + 1];
      if (!next) return text;
      if (text.endsWith("\u00ad")) return text.slice(0, -1);
      // A printed hyphen can belong to either the word or the break.
      if (/[\p{L}\p{N}][‐-]$/u.test(text) && /^[\p{L}\p{N}]/u.test(next.text)) return text;
      if (endsEarly(line, next, edge)) return text + "\n";
      return text + (WITHOUT_BLANK.test(text.match(/.$/u)[0] + next.text.match(/^./u)[0]) ? "" : " ");
    })
    .join("");
}

/** The paragraphs of a page: their `pieces`, their `text` and the `height` of their letters. */
export function paragraphsOf(pieces) {
  const lines = linesOf(pieces);
  const full = lines.map((line, i) => {
    const next = lines[i + 1];
    return !!next && goesOn([line], next, true, 2) && !endsEarly(line, next, edgeOf([line], lines));
  });
  // Reports and theses in Chinese have more room between their lines than others between paragraphs.
  const gaps = lines
    .flatMap((line, i) => (full[i] ? (lines[i + 1].top - line.bottom) / line.height : []))
    .sort((a, b) => a - b);
  const usual = 1.15 * (gaps[gaps.length >> 1] ?? 0);
  const paragraphs = [];
  for (const [i, line] of lines.entries()) {
    const last = paragraphs.at(-1);
    if (last && goesOn(last, line, full[i - 1], usual)) last.push(line);
    else paragraphs.push([line]);
  }
  return paragraphs.map((own) => ({
    height: own[0].height,
    pieces: own.flatMap((line) => line.pieces),
    text: own.length > 1 ? joined(own, edgeOf(own, lines)) : own[0].text,
  }));
}
