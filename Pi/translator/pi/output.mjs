import { randomUUID } from "node:crypto";
import { loadConfig, translateOutput } from "../shared/core.mjs";
import { TOOL } from "../shared/features.mjs";
import { needsTranslation } from "../shared/literals.mjs";
import { showPreview } from "./card.mjs";
import { translationRequest } from "./model.mjs";
import { createTraceWriter } from "./trace.mjs";

export const OUTPUT_ENTRY_TYPE = "output-translation";

// One-shot runs must wait for the whole job; a live UI can show the translation later.
export function waitForOutputDisplay(done, ctx) {
  let timer, signal, stop;
  return Promise.race([
    done,
    new Promise((resolve) => {
      stop = resolve;
      try {
        signal = ctx.signal;
      } catch {
        resolve();
        return;
      }
      if (signal?.aborted) {
        resolve();
        return;
      }
      signal?.addEventListener("abort", stop, { once: true });
      timer = setInterval(() => {
        try {
          if (signal?.aborted || ctx.hasPendingMessages?.()) resolve();
        } catch {
          resolve();
        }
      }, 100);
    }),
  ]).finally(() => {
    clearInterval(timer);
    signal?.removeEventListener("abort", stop);
  });
}

export function createOutputHandler(pi, { getConfig = () => loadConfig(undefined, "pi"), usage } = {}) {
  let disposed = false,
    generation = 0,
    pending = 0,
    warned = false;
  const active = new Map();
  const claims = new Set();
  const handler = async (event, ctx) => {
    const message = event.message;
    // An answer cut at the token limit ('length') is the answer the person sees.
    if (
      event.outcome !== "completed" ||
      message?.role !== "assistant" ||
      !["stop", "length"].includes(message.stopReason) ||
      message.content.some((p) => p.type === "toolCall")
    )
      return;
    const original = message.content
      .filter((p) => p.type === "text")
      .map((p) => p.text)
      .join("\n");
    if (!needsTranslation(original, { output: true }) || (!event.subagent && handler.ownedByParent?.(ctx))) return;
    const owner = generation;
    const subagent = event.subagent;
    const matches = (data) =>
      subagent
        ? data?.subagent?.toolCallId === subagent.toolCallId && data.subagent.index === subagent.index
        : !data?.subagent && data?.messageEntryId === event.messageEntryId;
    let manager,
      sessionId,
      controller,
      claim,
      started = false,
      config,
      hasUI,
      tui;
    let writer, trace;
    const names = {};
    const assertCurrent = () => {
      if (
        disposed ||
        owner !== generation ||
        !manager ||
        ctx.sessionManager !== manager ||
        manager.getSessionId() !== sessionId
      ) {
        throw new Error("Session changed while translating output");
      }
    };
    const save = (outcome) => {
      assertCurrent();
      if (!trace) {
        writer = createTraceWriter(manager, "output");
        trace = {
          schemaVersion: 1,
          direction: "output",
          requestId: randomUUID(),
          receivedAt: new Date().toISOString(),
          original,
          ...(subagent ? { subagent } : { messageEntryId: event.messageEntryId }),
          traceFile: writer.path,
        };
        writer.append({ ...trace, status: "started" });
      }
      if (!outcome) return;
      const branch = manager.getBranch?.() || [],
        at = branch.findIndex((e) =>
          subagent
            ? e.type === "message" &&
              e.message?.role === "toolResult" &&
              e.message.toolCallId === (subagent.parentToolCallId ?? subagent.toolCallId)
            : e.id === event.messageEntryId,
        );
      const late = at >= 0 && branch.slice(at + 1).some((e) => e.type === "message");
      const data = {
        ...trace,
        ...outcome,
        model: names.model,
        ...(names.fallbackFrom && { fallbackFrom: names.fallbackFrom }),
        thinkingLevel: names.thinkingLevel,
        ...(late && { answerStart: original.trim().split("\n")[0].slice(0, 80) }),
        completedAt: new Date().toISOString(),
      };
      writer.append(data);
      pi.appendEntry(OUTPUT_ENTRY_TYPE, data); // NEVER sendMessage or replace the assistant's message
      showPreview(data, ctx);
    };
    try {
      manager = ctx.sessionManager;
      sessionId = manager.getSessionId();
      hasUI = ctx.hasUI;
      tui = hasUI && ctx.mode === "tui";
      assertCurrent();
      if (
        (manager.getBranch?.() || []).some(
          (e) => e.type === "custom" && e.customType === OUTPUT_ENTRY_TYPE && matches(e.data),
        )
      )
        return;
      if (
        [...claims].some(
          (item) => item.owner === owner && item.manager === manager && item.sessionId === sessionId && matches(item),
        )
      )
        return;
    } catch {
      return;
    } // An invalidated context: never touch a replacement session.
    try {
      config = getConfig(ctx);
    } catch (error) {
      // Bad config need not create a card after every answer when Output may be off.
      if (!warned) {
        warned = true;
        try {
          if (hasUI) ctx.ui.notify(`${TOOL}: ${error.message}`, "warning");
          else process.stderr.write(`[${TOOL}] ${error.message}\n`);
        } catch {
          /* No UI. */
        }
      }
      return;
    }
    controller = new AbortController();
    claim = { owner, manager, sessionId, subagent, messageEntryId: event.messageEntryId };
    claims.add(claim);
    active.set(controller, (why) => {
      try {
        if (trace)
          save({ status: "cancelled", error: `Output translation stopped by ${why}. Original answer retained.` });
      } catch {
        /* Never block the change. */
      }
    });
    // An ordinary turn abort does not invalidate a completed answer.
    const signal = AbortSignal.any([controller.signal, event.signal].filter(Boolean));
    const ask = translationRequest(ctx, names, {
      assertCurrent,
      usage,
      direction: subagent ? "subagent" : "output",
      onRequest: () => {
        if (!started) pending++;
        started = true;
        if (ctx.hasUI)
          ctx.ui.setStatus(
            OUTPUT_ENTRY_TYPE,
            `${TOOL} · Output: translating to Chinese…${tui ? " (Ctrl+Alt+C to cancel)" : ""}`,
          );
      },
    });
    const done = (async () => {
      try {
        let result = await translateOutput(original, {
          config,
          signal,
          onStart: () => save(),
          complete: ask(false),
          fallback: ask(true),
        });
        assertCurrent();
        if (signal.aborted) result = { status: "cancelled", error: "translation cancelled" };
        if (result.status === "skipped") return;
        save(
          result.status === "translated"
            ? { status: "translated", translated: result.text, usage: result.usage }
            : {
                status: result.status,
                error: `Output translation unavailable: ${result.error}. Original answer retained.`,
              },
        );
      } catch {
        const error = "Output translation trace or preview failed. Original answer retained.";
        try {
          save({ status: "failed", error });
        } catch {
          /* Never affect the completed main answer. */
        }
        try {
          assertCurrent();
          if (ctx.hasUI) ctx.ui.notify(error, "warning");
          else process.stderr.write(error + "\n");
        } catch {
          /* Invalidated context getters must not escape. */
        }
      } finally {
        active.delete(controller);
        claims.delete(claim);
        if (started && --pending === 0) {
          try {
            assertCurrent();
            if (ctx.hasUI) ctx.ui.setStatus(OUTPUT_ENTRY_TYPE, undefined);
          } catch {
            /* Never clear a replacement session's status. */
          }
        }
      }
    })();
    // The subagent batch owns the UI wait so reports stay sequential.
    await (hasUI && !subagent ? waitForOutputDisplay(done, ctx) : done);
  };
  handler.subagent = (message, subject, ctx, signal) =>
    handler({ outcome: "completed", message, subagent: subject, signal }, ctx);
  handler.cancel = () => {
    const count = active.size;
    for (const controller of active.keys()) controller.abort(new Error("Output translation cancelled"));
    return count;
  };
  handler.invalidate = (why = "navigation or a session change") => {
    for (const stopped of active.values()) stopped(why);
    generation++;
    handler.cancel();
  };
  handler.dispose = () => {
    handler.invalidate("a reload or shutdown");
    disposed = true;
  };
  return handler;
}
