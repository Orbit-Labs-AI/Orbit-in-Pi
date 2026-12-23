import { TOOL } from "./features.js";
import { needsTranslation } from "./literals.js";
import { memoryModes, recallFor, inSessionQueue, modesFor, invoke, worker, refreshFor } from "./session.js";
import {
  setAnswer,
  setPrompt,
  member,
  serialized,
  outputWarning,
  writeAnswerRow,
  writePromptRow,
  readWaiting,
  writeWaiting,
  readRecall,
  readTasks,
  writeTasks,
  writeMemory,
} from "./state.js";

const waitingUpdates = new Map();
const taskUpdates = new Map();
const waitingPrompts = new Map();
const remoteSessions = new Set();
const WAITING_LIMIT = 20;
// Link asynchronously, but retain writes until the step ends or the session closes.
export const links = new Set();
export function linkRow($, sessionId, requestId, row) {
  const write = invoke($, { operation: "link", sessionId, requestId, row }, undefined, 10000).catch(() => {});
  links.add(write);
  void write.finally(() => links.delete(write));
}
const promptRecord = ({ original, translated, submitted }) => ({
  original,
  translated,
  ...(typeof submitted === "string" && { submitted }),
});
async function drawnElsewhere($, sessionId) {
  try {
    return (await $.session.surfaces()).some((surface) => surface !== "terminal") || remoteSessions.has(sessionId);
  } catch {
    return remoteSessions.has(sessionId);
  } // A host without $.session.surfaces.
}
// The desktop app uses its own row IDs, sometimes available only after the turn ends.
export const unmapped = new Map();
const mapping = new Map(); // sessionId -> { running, again, last }
export function addUnmapped(sessionId, entries) {
  const list = (unmapped.get(sessionId) || []).filter((entry) => !entries.some((added) => added.row === entry.row));
  unmapped.set(sessionId, [...list, ...entries.map((entry) => ({ ...entry, misses: 0 }))].slice(-500));
}
export async function mapRows($, sessionId, { tries = 1, throttled = false } = {}) {
  const state = mapping.get(sessionId) ?? {};
  mapping.set(sessionId, state);
  // Coalesce a request made during a lookup into one more pass.
  if (state.running) return void (!throttled && (state.again = Math.max(state.again ?? 0, tries)));
  if (!unmapped.get(sessionId)?.length) return;
  state.running = true;
  try {
    const now = await $.clock.now();
    if ((throttled && now - (state.last ?? -Infinity) < 30000) || !(await drawnElsewhere($, sessionId))) return;
    state.last = now;
    const entries = unmapped.get(sessionId);
    let missing;
    for (let attempt = 1; ; attempt++) {
      const result = await invoke(
        $,
        { operation: "ids", sessionId, rows: entries.map((entry) => entry.row) },
        undefined,
        10000,
      );
      if (result.status !== "ids" || (await $.session.id()) !== sessionId) return;
      for (const { row, ids, text } of result.rows) {
        const entry = entries.findLast((candidate) => candidate.row === row);
        for (const id of entry ? ids : []) {
          if (entry.direction === "output")
            await writeAnswerRow($, `row:${id}`, { translated: entry.translated, text });
          else await writePromptRow($, `row:${id}`, promptRecord(entry));
        }
      }
      missing = new Set(result.missing);
      if (!missing.size || attempt >= tries) break;
      await $.clock.sleep(500);
    }
    unmapped.set(
      sessionId,
      (unmapped.get(sessionId) || []).filter(
        (entry) => !entries.includes(entry) || (missing.has(entry.row) && ++entry.misses < 10),
      ),
    );
  } finally {
    const again = state.again;
    Object.assign(state, { running: false, again: 0 });
    if (again) void mapRows($, sessionId, { tries: again }).catch(() => {});
  }
}
export async function noteSurface($, e) {
  if (e.surface === "terminal") return;
  const sessionId = await $.session.id();
  remoteSessions.add(sessionId);
  void adopt($, sessionId).catch(() => {});
  void mapRows($, sessionId, { throttled: true }).catch(() => {});
}

const isText = (block) => block?.type === "text" && typeof block.text === "string";
export const textOf = (content) =>
  (Array.isArray(content) ? content : [])
    .filter(isText)
    .map((block) => block.text)
    .join("\n");
export const answerBlock = (content) => (Array.isArray(content) ? Math.max(0, content.findLastIndex(isText)) : 0);
function promptBlock(content, sent) {
  if (!Array.isArray(content)) return 0;
  const holding =
    typeof sent === "string" && sent.trim()
      ? content.findIndex((block) => isText(block) && block.text.includes(sent.trim()))
      : -1;
  return Math.max(0, holding >= 0 ? holding : content.findIndex(isText));
}
// Desktop context around the person’s words is not part of the translation.
const CONTEXT =
  "system-reminder|widget_context_hint|session-mentions|terminal-selection|sync_sources|uploaded_files|cu_window_hints|preview-annotation-context|launch-selected-element";
const HEAD = new RegExp(`^\\s*<(${CONTEXT})(?:\\s[^>]*)?>[\\s\\S]*?</\\1>[ \\t]*(?:\\n\\s*|$)`, "u");
const TAIL = new RegExp(`(?:^|\\n)\\s*<(${CONTEXT})(?:\\s[^>]*)?>[\\s\\S]*?</\\1>\\s*$`, "u");
export function personText(text) {
  let body = text;
  for (let match; (match = HEAD.exec(body));) body = body.slice(match[0].length);
  for (let match; (match = TAIL.exec(body));) body = body.slice(0, match.index);
  return body;
}
// Whole-line matches prevent a short prompt from claiming part of another.
export function promptAt(text, prompt) {
  const needle = prompt.trim();
  if (!needle) return -1;
  for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + 1)) {
    const end = at + needle.length,
      lineEnd = text.indexOf("\n", end);
    if (
      /^[ \t]*$/.test(text.slice(text.lastIndexOf("\n", at - 1) + 1, at)) &&
      /^[ \t]*$/.test(text.slice(end, lineEnd < 0 ? undefined : lineEnd))
    )
      return at;
  }
  return -1;
}
export const holdsPrompt = (text, prompt) => promptAt(text, prompt) >= 0;
// Queued prompts can be stored long after submission, even across a reload.
export async function waitingFor($, sessionId, reread = false) {
  if (reread || !waitingPrompts.has(sessionId)) {
    let saved;
    try {
      ({ value: saved } = await readWaiting($, member(sessionId)));
    } catch {
      /* Display only. */
    }
    const own = waitingPrompts.get(sessionId) || [];
    const known = new Set(own.map((entry) => entry.requestId));
    const added = (Array.isArray(saved) ? saved : []).filter(
      (entry) => typeof entry?.text === "string" && typeof entry.original === "string" && !known.has(entry.requestId),
    );
    waitingPrompts.set(sessionId, [...own, ...added]);
  }
  return waitingPrompts.get(sessionId);
}
async function keepWaiting($, sessionId, entries) {
  waitingPrompts.set(sessionId, entries.slice(-WAITING_LIMIT));
  try {
    await writeWaiting($, member(sessionId), waitingPrompts.get(sessionId));
  } catch {
    /* Display only. */
  }
}
export function changeWaiting($, sessionId, change) {
  return serialized(waitingUpdates, sessionId, async () =>
    keepWaiting($, sessionId, change(await waitingFor($, sessionId))),
  );
}
export const submitting = new Map();
// Match queued entries at most once and replace only the person’s words.
const typed = (entry) => entry.stored ?? entry.original;
export function toEnglish(content, entries, bound) {
  const taken = [];
  const blocks = content.map((block) => {
    if (!isText(block)) return block;
    const exact = entries.findLast((entry) => !taken.includes(entry) && typed(entry).trim() === block.text.trim());
    if (exact) {
      taken.push(exact);
      return { ...block, text: exact.text };
    }
    let text = block.text;
    for (const entry of entries.toSorted((a, b) => typed(b).trim().length - typed(a).trim().length)) {
      const at = taken.includes(entry) ? -1 : promptAt(text, typed(entry));
      if (at < 0) continue;
      taken.push(entry);
      text = text.slice(0, at) + entry.text + text.slice(at + typed(entry).trim().length);
    }
    return text === block.text ? block : { ...block, text };
  });
  if (taken.length) return { content: blocks, taken: entries.filter((entry) => taken.includes(entry)) };
  // An SDK prompt can span several text blocks.
  const joined = blocks
    .filter(isText)
    .map((block) => block.text)
    .join("\n");
  const spread = [...entries, ...(bound ? [bound] : [])].findLast((entry) => promptAt(joined, typed(entry)) >= 0);
  if (spread) {
    const at = promptAt(joined, typed(spread));
    return {
      content: [
        ...blocks.filter((block) => !isText(block)),
        { type: "text", text: joined.slice(0, at) + spread.text + joined.slice(at + typed(spread).trim().length) },
      ],
      taken: [spread],
    };
  }
  if (!bound) return { content: blocks, taken };
  const needle = bound.original.trim();
  let index = blocks.findIndex((block) => isText(block) && block.text.includes(needle));
  const whole = index < 0 || needsTranslation(personText(blocks[index].text).replace(needle, ""));
  if (index < 0) index = blocks.findIndex((block) => isText(block) && personText(block.text).trim());
  if (index < 0) return { content: blocks, taken };
  const { text } = blocks[index];
  blocks[index] = {
    ...blocks[index],
    text: whole ? text.replace(personText(text).trim(), () => bound.text) : text.replace(needle, () => bound.text),
  };
  return { content: blocks, taken: [bound] };
}
const NOT_STORED = `${TOOL}: this prompt's row could not be stored in English; the model may read it as typed.`;
export async function placePrompt($, e, next) {
  let row = e,
    taken = [],
    sessionId,
    missed = false;
  try {
    const content = e.message?.content;
    if (Array.isArray(content) && textOf(content).trim()) {
      sessionId = await $.session.id();
      const bound = submitting.get(sessionId);
      let swapped = toEnglish(content, await waitingFor($, sessionId));
      // Another loaded copy may already have updated the waiting list.
      if (!swapped.taken.length) swapped = toEnglish(content, await waitingFor($, sessionId, true), bound);
      ({ taken } = swapped);
      missed = bound !== undefined && !taken.length;
      if (taken.length) {
        row = { ...e, message: { ...e.message, content: swapped.content } };
        await changeWaiting($, sessionId, (entries) => entries.filter((entry) => !taken.includes(entry)));
      }
    }
  } catch {
    missed = sessionId !== undefined && submitting.has(sessionId);
  }
  if (missed) await outputWarning($, NOT_STORED);
  const stored = await next(row);
  // The engine ignores rewrites of some queued image prompts.
  if (taken.some((entry) => textOf(stored?.message?.content).includes(entry.original.trim())))
    await outputWarning($, NOT_STORED);
  else if (taken.length) await placeOriginal($, row, stored, sessionId, taken).catch(() => {});
  return stored;
}
async function placeOriginal($, e, stored, sessionId, taken) {
  const uuid = stored?.uuid || e.uuid;
  if (!uuid) return;
  const join = (field) => taken.map((entry) => entry[field]).join("\n\n");
  const record = { original: join("original"), translated: join("translated"), submitted: join("text") };
  await setPrompt($, uuid, record, promptBlock(stored?.message?.content ?? e.message?.content, record.submitted));
  linkRow($, sessionId, taken[0].requestId, uuid);
  // A folded prompt’s display identity can differ from its transcript ID.
  if ((stored?.message?.type ?? e.message?.type) === "attachment") {
    addUnmapped(sessionId, [{ row: uuid, direction: "input", folded: true, ...record }]);
    void mapRows($, sessionId, { tries: 8 }).catch(() => {});
  }
}
// A resumed conversation can be loaded under a new session ID.
export const loaded = new Map(); // sessionId -> { fork, workspace, retryAt }
export async function adopt($, sessionId, { fork = false, workspace } = {}) {
  const seen = loaded.get(sessionId),
    now = await $.clock.now();
  if (seen && !(fork && !seen.fork) && !(seen.retryAt <= now)) return;
  const state = { fork: fork || seen?.fork === true, workspace: workspace ?? seen?.workspace };
  loaded.set(sessionId, state);
  try {
    if (!seen) await inSessionQueue(sessionId, () => refreshFor($, sessionId));
  } finally {
    void restoreRows($, sessionId, state).catch(() => {
      state.retryAt = now + 30000;
    });
  }
}
async function restoreRows($, sessionId, state) {
  const { value } = await readRecall($, member(sessionId));
  for (const entry of Array.isArray(value) ? value : []) recallFor(sessionId).remember(entry);
  const result = await worker($, {
    operation: "rows",
    sessionId,
    fork: state.fork,
    ...(state.workspace && { workspace: state.workspace }),
  });
  if (result.status !== "rows") throw new Error("Display rows unavailable");
  // Some forks identify their source only by inherited row IDs.
  if (result.orphan === true)
    lookups.set(sessionId, { workspace: state.workspace, asked: new Set(), fresh: [], asks: 0 });
  else lookups.delete(sessionId);
  await placeRows($, sessionId, result);
}
export const lookups = new Map();
export async function lookUp($, row) {
  if (!lookups.size) return;
  const sessionId = await $.session.id(),
    lookup = lookups.get(sessionId);
  if (!lookup || lookup.asked.has(row)) return;
  lookup.asked.add(row);
  lookup.fresh.push(row);
  if (lookup.running) return;
  lookup.running = true;
  try {
    while (lookup.fresh.length && lookups.get(sessionId) === lookup) {
      if (lookup.asks++ === 3) return void lookups.delete(sessionId);
      await $.clock.sleep(100); // The rows drawn together go in one ask.
      const result = await worker($, {
        operation: "rows",
        sessionId,
        fork: true,
        workspace: lookup.workspace,
        seen: lookup.fresh.splice(0),
      });
      if (result.status === "rows" && typeof result.parent === "string") {
        lookups.delete(sessionId);
        await placeRows($, sessionId, result);
      }
    }
  } finally {
    lookup.running = false;
  }
}
async function placeRows($, sessionId, result) {
  if ((await $.session.id()) !== sessionId) return;
  for (const entry of Array.isArray(result.recall) ? result.recall : [])
    recallFor(sessionId).remember(entry, { replay: false });
  await Promise.all(
    result.rows.map(async (entry) => {
      if (entry.display) await placeTask($, sessionId, entry);
      if (!entry.row) return;
      // Only the matching block of a multi-block message should show the drawing.
      if (entry.direction === "output") return setAnswer($, entry.row, { translated: entry.translated });
      recallFor(sessionId).remember(entry);
      return setPrompt($, entry.row, promptRecord(entry));
    }),
  );
  if (result.rows.length) {
    addUnmapped(
      sessionId,
      result.rows.filter((entry) => entry.row),
    );
    void mapRows($, sessionId).catch(() => {});
  }
  if (typeof result.parent === "string") await inherit($, sessionId, result.parent);
}
async function inherit($, sessionId, parent) {
  await inSessionQueue(sessionId, async () => {
    if ((await $.env.get("TRANSLATOR_NO_PERSIST")) === "1") {
      if (Object.keys(await modesFor($, sessionId)).length || !memoryModes.has(parent)) return;
      memoryModes.set(sessionId, { ...memoryModes.get(parent) });
      await writeMemory($, member(sessionId), memoryModes.get(sessionId));
    } else {
      if (await $.store.get(`modes:${sessionId}`)) return;
      const modes = await $.store.get(`modes:${parent}`);
      if (!modes) return;
      await $.store.set(`modes:${sessionId}`, modes);
    }
    await refreshFor($, sessionId);
  });
}
export const taskId = (display, direction) => `${display.kind}:${display.id}:${direction}`;
export async function placeTask($, sessionId, data) {
  const { display, original, translated, turnId, inputDisplay, submitted } = data;
  const direction = inputDisplay ? "input" : data.direction;
  if (!display || typeof original !== "string" || typeof translated !== "string") return;
  const id = `${member(sessionId)}:${taskId(display, direction)}`;
  await serialized(taskUpdates, id, async () => {
    for (let attempt = 0; attempt < 16; attempt++) {
      const { value, version } = await readTasks($, id);
      const kept = (Array.isArray(value) ? value : []).filter(
        (entry) => entry.turnId !== turnId || entry.original !== original,
      );
      const written = await writeTasks(
        $,
        id,
        [
          ...kept,
          {
            original,
            translated,
            turnId,
            ...(inputDisplay && { inputDisplay }),
            ...(typeof submitted === "string" && { submitted }),
          },
        ].slice(-16),
        { ifVersion: version },
      );
      if (written.isSet) return;
    }
  });
}
