import { createHash } from "node:crypto";
import { CONTRACT, createHistory, historyPath, optionalHistory } from "../shared/history.mjs";
import { TRANSLATED as ENTRY_TYPE } from "../src/kit/prompt.ts";

export { ENTRY_TYPE };

export function sessionHistory(ctx, stores, warn) {
  const path = ctx.sessionManager.getSessionFile() ? historyPath() : undefined;
  const id = path || ctx.sessionManager.getSessionId();
  let store = stores.get(id);
  if (!store) stores.set(id, (store = optionalHistory(createHistory(path), warn)));
  return {
    get(text) {
      const branch = ctx.sessionManager.getBranch?.() || [];
      const entry = branch.findLast(
        (e) =>
          e.type === "custom" &&
          e.customType === ENTRY_TYPE &&
          e.data?.status === "translated" &&
          e.data.original === text &&
          e.data.translated &&
          (!e.data.contract || e.data.contract === CONTRACT),
      );
      return entry ? entry.data : store.get(text);
    },
    put: store.put,
  };
}

// Pi may resize images and append notes, so compare their count, not their encoded bytes.
const promptKey = (text, images) =>
  createHash("sha256")
    .update(
      JSON.stringify([
        ["text", text],
        ["images", images],
      ]),
    )
    .digest("hex");
export const inputKey = (text, images) => promptKey(text, images?.length ?? 0);
const IMAGE_NOTE = /^\[Image[ :].*\]$/u;
export function deliveredKeys(content, waiting) {
  const parts = typeof content === "string" ? [{ type: "text", text: content }] : content;
  if (!Array.isArray(parts)) return [];
  const texts = [];
  let images = 0;
  for (const part of parts) {
    if (part?.type === "text" && typeof part.text === "string") texts.push(part.text);
    else if (part?.type === "image") images++;
    else return [];
  }
  if (texts.length !== 1) return [];
  const [text] = texts,
    keys = [],
    at = text.lastIndexOf("\n\n");
  const add = (value, count) => {
    keys.push(promptKey(value, count));
    for (const item of waiting)
      if (item.expanded && item.data.imageCount === count && item.expanded(value)) keys.push(item.key);
  };
  add(text, images);
  const notes = at < 0 ? [] : text.slice(at + 2).split("\n");
  if (notes.length && notes.every((line) => IMAGE_NOTE.test(line))) {
    add(text.slice(0, at), images + notes.filter((line) => line.startsWith("[Image omitted:")).length);
  }
  return keys;
}
export const delivers = (content, item) => deliveredKeys(content, [item]).includes(item.key);

// Two line breaks separate Pi's queued messages and the draft. Never match fragments of the user's own English.
export function restoredQueue(text, waiting, current) {
  let through = 0;
  const remaining = waiting.filter((item) => {
    if (!item.data || item.ambiguous || !current(item)) return true;
    const framed = "\n\n" + text + "\n\n";
    for (const sent of [item.sent, item.data.submitted]) {
      const at = framed.indexOf("\n\n" + sent + "\n\n");
      if (at < 0) continue;
      text = text.slice(0, at) + item.data.original + text.slice(at + sent.length);
      through = Math.max(at, through - sent.length) + item.data.original.length;
      return false;
    }
    return true;
  });
  return { text, through, remaining };
}

const userText = (message) =>
  typeof message?.content === "string"
    ? message.content
    : message?.content
        ?.filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("");

// Only the rows Pi is refilling count. A typed English prompt can equal any number of translated ones.
function originalsFor(entries, keepExpanded) {
  const byId = new Map(),
    legacy = new Map();
  for (const entry of entries) {
    const data = entry.data;
    if (
      entry.type !== "custom" ||
      entry.customType !== ENTRY_TYPE ||
      data?.status !== "translated" ||
      typeof data.original !== "string"
    )
      continue;
    if (data.userMessageId) byId.set(data.userMessageId, data.original);
    else
      for (const text of [data.submitted, data.translated]) {
        if (text) legacy.set(text, legacy.has(text) && legacy.get(text) !== data.original ? undefined : data.original);
      }
  }
  let cursor = 0;
  return (text) => {
    while (cursor < entries.length) {
      const entry = entries[cursor++];
      if (entry.type !== "message" || entry.message?.role !== "user") continue;
      const stored = userText(entry.message);
      if (!stored) continue;
      if (text === stored) {
        // Equal reply comments can refer to different quotations. Rich Content needs the quotation to tell them apart.
        if (keepExpanded?.(text)) return text;
        return byId.get(entry.id) ?? legacy.get(text) ?? text;
      }
      // Pi has changed its refill order. Never guess which row we saw.
      cursor = entries.length;
    }
    return text;
  };
}

// Two loads can overlap. Replace our own hook rather than wrapping it, and never undo a later owner's method.
const NATIVE = Symbol.for("orbit.translator.native");
function replace(target, name, wrap) {
  const current = target?.[name];
  if (typeof current !== "function") return;
  const native = current[NATIVE] ?? current;
  const method = wrap(native);
  Object.defineProperty(method, NATIVE, { value: native });
  target[name] = method;
  return () => {
    if (target[name] === method) target[name] = native;
  };
}

// Pi exposes neither a history refill hook nor the inputs Enter holds while a prompt is in preflight.
export function originalsInHistory(Editor, InteractiveMode) {
  const state = {};
  const restoreRender = replace(
    InteractiveMode?.prototype,
    "renderSessionEntries",
    (render) =>
      function (entries, options) {
        state.screen = new WeakRef(this);
        if (!options?.populateHistory) return render.call(this, entries, options);
        state.original = originalsFor(entries, state.keepExpanded);
        try {
          return render.call(this, entries, options);
        } finally {
          state.original = undefined;
        }
      },
  );
  const restoreHistory = replace(
    Editor?.prototype,
    "addToHistory",
    (add) =>
      function (text) {
        return add.call(this, state.original?.(text) ?? text);
      },
  );
  const screen = (ctx) => {
    const view = state.screen?.deref();
    return view && view.sessionManager === ctx.sessionManager ? view : undefined;
  };
  const held = (ctx) => {
    const list = screen(ctx)?.pendingUserInputs;
    return Array.isArray(list) && list.every((text) => typeof text === "string") ? list : [];
  };
  return {
    held,
    dispose() {
      restoreRender?.();
      restoreHistory?.();
    },
    set keepExpanded(check) {
      state.keepExpanded = check;
    },
    focused(ctx) {
      const view = screen(ctx);
      return view?.ui?.getFocusedComponent?.() === view?.editor ? view?.editor : undefined;
    },
    // Pi runs a command of an extension at once, also during a run. Only its main loop cannot while a prompt is translated.
    runCommands(ctx) {
      const view = screen(ctx);
      if (typeof view?.isExtensionCommand !== "function" || typeof view.session?.prompt !== "function") return;
      const prompts = held(ctx);
      for (let at = 0; at < prompts.length;) {
        if (!view.isExtensionCommand(prompts[at])) at++;
        else view.session.prompt(...prompts.splice(at, 1)).catch((error) => view.showError(error.message));
      }
    },
    async steer(ctx) {
      const view = screen(ctx);
      const session = view?.session;
      if (typeof session?.prompt !== "function") return;
      const prompts = held(ctx);
      while (prompts.length) {
        const text = prompts.shift();
        session.prompt(text, { streamingBehavior: "steer" }).then(
          () => {
            if (session === view.session) view.updatePendingMessagesDisplay?.();
          },
          (error) => {
            if (session !== view.session) return;
            view.editor.setText([text, ctx.ui.getEditorText()].filter(Boolean).join("\n\n"));
            view.showError(error.message);
          },
        );
        // Pi first looks up the command in what starts with a slash. The next prompt would overtake it.
        await new Promise(setImmediate);
      }
    },
  };
}

// What is typed while Pi is idle names no queue. If a run starts before its translation is back, Pi refuses the prompt and
// its words are gone. It joins that run instead, like one typed during it. The result takes the hook away again.
export function steerLatePrompts(AgentSession) {
  return replace(
    AgentSession?.prototype,
    "prompt",
    (prompt) =>
      function (text, options) {
        const typed = !options?.source && this.extensionRunner?.createContext?.().mode === "tui";
        return prompt.call(this, text, typed ? { streamingBehavior: "steer", ...options } : options);
      },
  );
}

// After /tree or /fork, Pi fills the editor from the stored English row after all handlers return. /fork and /clone write
// over prompts that have just come back unsent.
const EDITOR = Symbol.for("orbit.translator.editor");
export function originalsInEditor(Editor) {
  const state = (globalThis[EDITOR] ??= {});
  const restore = replace(
    Editor?.prototype,
    "setText",
    (set) =>
      function (text) {
        const { armed } = state;
        if (!armed?.moved) return set.call(this, text);
        state.armed = undefined;
        const stored = armed.english !== undefined && text?.trim() === armed.english.trim();
        set.call(this, stored ? armed.original : text);
        // Rich Content knows a message by its whole text, so the unsent prompts follow on their own.
        if (armed.unsent) set.call(this, [this.getText(), armed.unsent].filter((part) => part.trim()).join("\n\n"));
      },
  );
  return {
    dispose() {
      restore?.();
    },
    arm(ctx, entryId, unsent) {
      state.armed = unsent ? { unsent } : undefined;
      try {
        const entries = ctx.sessionManager.getEntries();
        const card = entries.findLast(
          (e) =>
            e.type === "custom" &&
            e.customType === ENTRY_TYPE &&
            e.data?.status === "translated" &&
            e.data.userMessageId === entryId,
        );
        if (card) {
          const row = entries.find((entry) => entry.type === "message" && entry.id === entryId);
          state.armed = {
            unsent,
            english: userText(row?.message) ?? card.data.submitted ?? card.data.translated,
            original: card.data.original,
          };
        }
      } catch {
        /* Pi's text stays. */
      }
    },
    moved() {
      if (state.armed) state.armed.moved = true;
    },
  };
}
