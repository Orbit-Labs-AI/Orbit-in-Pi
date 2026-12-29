import { linesFor } from "./row-lines.mjs";
import { linesName, Rows } from "./rows.mjs";
import { node, sourceText } from "./view.mjs";

function compare(source) {
  const rows = [];
  let old = 0,
    fresh = 0,
    leftCount = 0,
    rightCount = 0;
  let removed = [],
    added = [];
  const pair = (left, right, changed = false) =>
    rows.push({ left, right, changed, text: (left?.text ?? "") + "\t" + (right?.text ?? "") });
  function flush() {
    for (let i = 0; i < Math.max(removed.length, added.length); i++) pair(removed[i], added[i], true);
    removed = [];
    added = [];
  }
  for (const line of source.split(/\r?\n/)) {
    if (rows.length + removed.length + added.length >= 200_000)
      throw new RangeError("The patch exceeds 200,000 lines.");
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    const inside = leftCount > 0 || rightCount > 0;
    if (hunk || (!inside && /^diff |^--- |^\+\+\+ /.test(line))) {
      flush();
      if (hunk) {
        old = Number(hunk[1]);
        leftCount = Number(hunk[2] ?? 1);
        fresh = Number(hunk[3]);
        rightCount = Number(hunk[4] ?? 1);
      }
      rows.push({ text: line, hunk: true });
    } else if (inside && line[0] === "-") {
      leftCount--;
      removed.push({ number: old++, text: line.slice(1) });
    } else if (inside && line[0] === "+") {
      rightCount--;
      added.push({ number: fresh++, text: line.slice(1) });
    } else if (inside && line[0] === " ") {
      leftCount--;
      rightCount--;
      flush();
      pair({ number: old++, text: line.slice(1) }, { number: fresh++, text: line.slice(1) });
    } else if (line && line[0] !== "\\") {
      flush();
      rows.push({ text: line, hunk: true });
    }
  }
  flush();
  span(rows);
  if (!rows.some((row) => row.changed)) throw new Error("No changed lines in unified diff format.");
  return rows;
}

/** What belongs to a head: to that of a file all up to the next one, to an @@ its lines. */
function span(rows) {
  let file, hunk;
  const close = (head, end) => {
    if (head !== undefined && end > head) rows[head].end = end;
  };
  for (const [i, { hunk: head, text }] of rows.entries()) {
    if (!head) continue;
    const lines = text.startsWith("@@");
    close(hunk, i - 1);
    hunk = lines ? i : undefined;
    if (lines) continue;
    // The head of a file has several lines, of which a patch without Git has only the last two.
    const follows = i > 0 && file !== undefined && rows[i - 1].hunk && !rows[i - 1].text.startsWith("@@");
    if (follows && !text.startsWith("diff ")) rows[i].start = file;
    else {
      close(file, i - 1);
      file = i;
    }
  }
  close(hunk, rows.length - 1);
  close(file, rows.length - 1);
}

/** The number before each side of a change, in digits, and what both sides need to stand beside each other. */
const NUMBER = 7;
const BESIDE = 96;

class Diff extends Rows {
  isNumbered = false;

  lineCounter(room) {
    const isBeside = room >= BESIDE;
    const own = (isBeside ? (room >> 1) - 1 : room) - NUMBER;
    this.root.classList.toggle("stacked", !isBeside);
    this.root.style.setProperty("--side", own);
    return ({ changed, hunk, left, right, text }) => {
      if (hunk) return linesFor(text, room);
      const before = left ? linesFor(left.text, own) : 0;
      const after = right ? linesFor(right.text, own) : 0;
      return isBeside ? Math.max(1, before, after) : changed ? before + after : after;
    };
  }

  render(row, item) {
    if (item.hunk) {
      row.classList.add("hunk");
      row.append(node("span", "value", item.text));
      return;
    }
    if (item.changed) row.classList.add("changed");
    for (const [side, value] of [
      ["before", item.left],
      ["after", item.right],
    ]) {
      const line = node("span", side);
      line.append(node("span", "side-number", value?.number ?? ""), node("span", "value", value?.text ?? ""));
      row.append(line);
    }
  }

  /** The side a selection keeps to, although the rows it goes through have both. */
  sideOf(a, b) {
    const [one, other] = [a, b].map(({ index, offset }) => {
      const { hunk, left } = this.rows[index];
      return hunk ? undefined : offset > (left?.text ?? "").length ? "right" : "left";
    });
    return one === other ? one : undefined;
  }

  between(a, b) {
    const side = this.sideOf(a, b);
    if (!side) return super.between(a, b);
    const lines = [];
    for (let i = a.index; i <= b.index; i++) {
      const row = this.rows[i];
      const text = row.hunk ? row.text : row[side]?.text;
      if (text === undefined) continue;
      const before = side === "right" ? (row.left?.text ?? "").length + 1 : 0;
      lines.push(text.slice(i === a.index ? a.offset - before : 0, i === b.index ? b.offset - before : undefined));
    }
    return lines.join("\n");
  }

  /** Whole rows as the patch has them: of each change first what goes, then what comes. */
  textOf(first, last) {
    const lines = [];
    let added = [];
    for (const { changed, hunk, left, right, text } of this.rows.slice(first, last + 1)) {
      if (!changed) lines.push(...added.splice(0), hunk ? text : ` ${left.text}`);
      else {
        if (left) lines.push(`-${left.text}`);
        if (right) added.push(`+${right.text}`);
      }
    }
    return [...lines, ...added].join("\n");
  }

  /** The file and its lines, as a review names them, not those of the patch. */
  nameOf(a, b) {
    const old = this.sideOf(a, b) === "left";
    // The head of a file has several lines, and its name may stand below this one.
    const lines = this.rows.findIndex(({ hunk }, i) => i >= a.index && !hunk);
    const headers = this.rows.slice(0, Math.max(a.index + 1, lines)).filter(({ hunk }) => hunk);
    const named = (mark) =>
      headers
        .findLast(({ text }) => text.startsWith(mark))
        ?.text.slice(4)
        .split("\t")[0];
    const names = old ? [named("--- "), named("+++ ")] : [named("+++ "), named("--- ")];
    const file = names.find((name) => name && name !== "/dev/null")?.replace(/^[ab]\//, "");
    const lineOf = ({ left, right }) => (old ? left : (right ?? left))?.number ?? [];
    const numbers = this.rows.slice(a.index, b.index + 1).flatMap(lineOf);
    const place = numbers.length ? linesName(numbers[0], numbers.at(-1)) + (old ? " before the change" : "") : "";
    return [file, place].filter(Boolean).join(", ") || undefined;
  }
}

export async function openView(stage, options) {
  const rows = compare(await sourceText(options.source));
  const view = new Diff(stage, options);
  view.root.classList.add("diff");
  view.parts = () =>
    rows
      .flatMap(({ hunk, text }, i) =>
        hunk && /^(?:\+\+\+|@@)/.test(text) ? [{ title: text.slice(0, 100), go: () => view.goTo(i + 1) }] : [],
      )
      .slice(0, 200);
  view.reset(rows);
  return view;
}
