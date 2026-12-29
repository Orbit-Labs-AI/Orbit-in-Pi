import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { createInputHandler } from "../../pi/input.mjs";
import { modelCalls } from "./model-calls.mjs";

export const dir = mkdtempSync(join(tmpdir(), "translator-pi-test-"));
process.env.TRANSLATOR_CONFIG = join(dir, "config.json");
delete process.env.TRANSLATOR_DISABLE;
after(() => rmSync(dir, { recursive: true, force: true }));

export function harness({ failure = false, mode = "tui" } = {}) {
  const entries = [], notifications = [], statuses = [], calls = [], branch = [], timeline = [];
  const h = { queued: true };
  const ctx = {
    model: { provider: "test", id: "translator", reasoning: true },
    mode, hasUI: true,
    sessionManager: {
      getSessionFile: () => undefined,
      getSessionId: () => "unit-test-session",
      getLeafId: () => branch.at(-1)?.id ?? null,
      getBranch: () => branch,
    },
    hasPendingMessages: () => h.queued,
    ui: {
      notify: (...args) => notifications.push(args),
      setStatus: (...args) => statuses.push(args),
    },
    modelRegistry: {
      find: (provider, id) => ({ provider, id }),
      streamSimple: (model, context, options) => {
        calls.push({ model, context, options });
        return { result: async () => {
          if (failure) throw new Error("test failure");
          return { stopReason: "stop", content: [{ type: "text", text: "Please check." }] };
        } };
      },
    },
  };
  const pi = { appendEntry: (...args) => {
    entries.push(args);
    branch.push({ type: "custom", id: `card-${entries.length}`, customType: args[0], data: args[1] });
    timeline.push("card");
  } };
  Object.assign(h, { ctx, pi, handler: createInputHandler(pi, { calls: modelCalls(pi) }), entries, notifications, statuses, calls, branch, timeline });
  h.deliver = (result, { message = { role: "user", content: [{ type: "text", text: result.text }, ...(result.images || [])], timestamp: Date.now() }, flush = true } = {}) => {
    h.handler.messageStart({ message }, ctx);
    timeline.push("user"); // Pi draws the user row after the extension's start hook.
    h.handler.messageEnd({ message }, ctx);
    branch.push({ type: "message", id: `user-${branch.length}`, message }); // Then persists after message_end.
    if (flush) h.handler.flush(ctx);
    return message;
  };
  return h;
}
