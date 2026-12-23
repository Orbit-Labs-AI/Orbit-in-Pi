// Claude Code requires every state key to be a literal in the file that touches it.
const ANSWERS = { plugin: "translator", key: "answers" };
const PROMPTS = { plugin: "translator", key: "prompts" };
const REPLY = { plugin: "translator", key: "reply" };
const WAITING = { plugin: "translator", key: "waiting" };
const RECALL = { plugin: "translator", key: "recall" };
const TASKS = { plugin: "translator", key: "tasks" };
const MEMORY = { plugin: "translator", key: "memory" };

export function readAnswerRow($, id) {
  return $.state.get({ ...ANSWERS, id });
}
export function writeAnswerRow($, id, value) {
  return $.state.set({ ...ANSWERS, id }, value);
}
export function readPromptRow($, id) {
  return $.state.get({ ...PROMPTS, id });
}
export function writePromptRow($, id, value) {
  return $.state.set({ ...PROMPTS, id }, value);
}
export function readReply($, id) {
  return $.state.get({ ...REPLY, id });
}
export function writeReply($, id, value) {
  return $.state.set({ ...REPLY, id }, value);
}
export function readWaiting($, id) {
  return $.state.get({ ...WAITING, id });
}
export function writeWaiting($, id, value) {
  return $.state.set({ ...WAITING, id }, value);
}
export function readRecall($, id) {
  return $.state.get({ ...RECALL, id });
}
export function writeRecall($, id, value) {
  return $.state.set({ ...RECALL, id }, value);
}
export function readTasks($, id) {
  return $.state.get({ ...TASKS, id });
}
export function writeTasks($, id, value, options) {
  return $.state.set({ ...TASKS, id }, value, options);
}
export function readMemory($, id) {
  return $.state.get({ ...MEMORY, id });
}
export function writeMemory($, id, value) {
  return $.state.set({ ...MEMORY, id }, value);
}

// Claude can switch the entire conversation to block IDs after a multi-block message.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const blockId = (uuid, block) => `${uuid.slice(0, 24)}${block.toString(16).padStart(12, "0")}`;
const rowIds = (uuid, block = 0) =>
  UUID.test(uuid) ? [...new Set([uuid, blockId(uuid, Number.isSafeInteger(block) && block >= 0 ? block : 0)])] : [uuid];
export function setAnswer($, uuid, value, block) {
  return Promise.all(rowIds(uuid, block).map((id) => writeAnswerRow($, `row:${id}`, value)));
}
export function setPrompt($, uuid, value, block) {
  return Promise.all(rowIds(uuid, block).map((id) => writePromptRow($, `row:${id}`, value)));
}
export const loopMember = (sessionId, agentId) =>
  agentId ? `${member(sessionId)}:agent:${agentId}` : member(sessionId);
export const loopKey = (sessionId, agentId) => `${sessionId}:${agentId ?? ""}`;
export const member = (sessionId) => `session:${sessionId}`;
// A rejected operation must not poison the next update for this key.
export function serialized(queues, key, run) {
  const pending = (queues.get(key) || Promise.resolve()).then(run);
  const settled = pending.catch(() => {});
  queues.set(key, settled);
  return pending.finally(() => {
    if (queues.get(key) === settled) queues.delete(key);
  });
}
export async function sessionModel($) {
  try {
    return (await $.session.model()) || null;
  } catch {
    return null;
  }
}
export async function abortable(promise, signal) {
  if (!signal) return promise;
  let abort;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        abort = () => reject(new Error("Translation cancelled"));
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) abort();
      }),
    ]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
export async function outputWarning($, message) {
  try {
    await $.ui.toast(message);
  } catch {
    /* UI failures must not affect the original answer. */
  }
}
