import { createHash } from "node:crypto";

// Only hashes and lengths cross the process boundary, not prompts or reports.
const KEY = "TRANSLATOR_PI_HANDOFF";
const digest = (text) => createHash("sha256").update(text).digest("hex");
const descriptor = (text, chain) =>
  (chain ? text.split("{previous}") : [text]).map((part) => ({ length: part.length, hash: digest(part) }));

// Without fixed text, a chain substitution would match every child.
export const hasHandoffAnchor = (text, chain) =>
  !chain || !text.includes("{previous}") || Boolean(text.replaceAll("{previous}", "").trim());

export function matchesHandoff(text, parts) {
  if (
    typeof text !== "string" ||
    !Array.isArray(parts) ||
    !parts.length ||
    parts.length > 128 ||
    !parts.every((part) => Number.isSafeInteger(part?.length) && part.length >= 0 && /^[a-f0-9]{64}$/.test(part.hash))
  )
    return false;
  const fixed = parts.reduce((n, part) => n + part.length, 0),
    slots = parts.length - 1;
  const width = slots ? (text.length - fixed) / slots : 0;
  if (slots ? !Number.isInteger(width) || width < 0 : text.length !== fixed) return false;
  let at = 0,
    previous,
    anchored = false;
  for (const [index, part] of parts.entries()) {
    const span = text.slice(at, at + part.length);
    if (digest(span) !== part.hash) return false;
    anchored ||= Boolean(span.trim());
    at += part.length;
    if (index < slots) {
      const value = text.slice(at, at + width);
      if (previous !== undefined && previous !== value) return false;
      previous = value;
      at += width;
    }
  }
  return at === text.length && (!slots || anchored);
}

export function createParentHandoff() {
  const pending = new Map();
  const publish = () => {
    if (pending.size)
      process.env[KEY] = JSON.stringify({ version: 1, parent: process.pid, tasks: [...pending.values()].flat() });
    else delete process.env[KEY];
  };
  return {
    prepare(id, plan) {
      const chain = plan.mode === "chain";
      const tasks = plan.tasks
        .filter(({ task }) => hasHandoffAnchor(task, chain))
        .map(({ task }) => descriptor(task, chain));
      if (tasks.length) pending.set(id, tasks);
      else pending.delete(id);
      publish();
    },
    finish(id) {
      pending.delete(id);
      publish();
    },
    clear() {
      pending.clear();
      publish();
    },
  };
}

// A reload must not interpret this process’s outgoing tasks as its own assignment.
const LEGACY_INHERITED = Symbol.for("orbit-labs.translator.handoff");
const INHERITED = globalThis[LEGACY_INHERITED] ? LEGACY_INHERITED : Symbol.for("orbit.translator.handoff");
export function childHandoff() {
  const inherited = (globalThis[INHERITED] ??= { raw: process.env[KEY], owned: false });
  let ticket;
  try {
    ticket = JSON.parse(inherited.raw);
  } catch {
    /* Ordinary/manual child. */
  }
  return {
    input(ctx, event) {
      inherited.owned =
        ctx.mode === "json" &&
        ticket?.version === 1 &&
        ticket.parent === process.ppid &&
        Array.isArray(ticket.tasks) &&
        ticket.tasks.some(
          (parts) =>
            matchesHandoff(event.text, parts) ||
            (event.text?.startsWith("Task: ") && matchesHandoff(event.text.slice(6), parts)),
        );
      return inherited.owned;
    },
    output: (ctx) => ctx.mode === "json" && inherited.owned,
  };
}
