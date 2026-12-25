import assert from "node:assert/strict";
import { Document } from "../../src/input/document.ts";

/** The sign that stands for the cursor in the drafts of these tests. */
const CURSOR = "‸";

/** `- one‸ two` as the lines of the editor and the place of its cursor. */
export function draftOf(marked) {
  const lines = marked.split("\n");
  const line = lines.findIndex((text) => text.includes(CURSOR));
  assert.ok(line >= 0, `a cursor in ${JSON.stringify(marked)}`);
  const col = lines[line].indexOf(CURSOR);
  return { lines: lines.with(line, lines[line].replace(CURSOR, "")), line, col };
}

export function markedDraft({ col, line, lines }) {
  return lines.with(line, lines[line].slice(0, col) + CURSOR + lines[line].slice(col)).join("\n");
}

/** What an edit makes of a draft; undefined where it leaves the key to Pi. */
export function edited(edit, marked) {
  const draft = draftOf(marked);
  const result = edit(new Document(draft.lines), draft);
  return result && markedDraft(result);
}
