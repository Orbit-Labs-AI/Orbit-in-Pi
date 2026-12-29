import { loadConfig, translateOutput } from "../shared/core.mjs";
import { TOOL } from "../shared/features.mjs";
import { analyzeOutput } from "../shared/literals.mjs";
import { sentence, showPreview } from "./card.mjs";
import { createJob } from "./job.mjs";
import { createScope } from "./scope.mjs";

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

export function createOutputHandler(
  pi,
  { getConfig = () => loadConfig(undefined, "pi"), calls, cancelKey, scope = createScope() } = {},
) {
  let warned = false;
  const active = new Map();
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
    let config;
    try {
      config = getConfig(ctx);
    } catch (error) {
      // Bad config need not create a card after every answer when Output may be off.
      if (!warned) {
        warned = true;
        try {
          if (ctx.hasUI) ctx.ui.notify(`${TOOL}: ${error.message}`, "warning");
          else process.stderr.write(`[${TOOL}] ${error.message}\n`);
        } catch {
          /* No UI. */
        }
      }
      return;
    }
    if (!config.outputEnabled) return;
    if (!event.subagent && handler.ownedByParent?.(ctx)) return;
    const original = message.content
      .filter((p) => p.type === "text")
      .map((p) => p.text)
      .join("\n");
    const analysis = analyzeOutput(original);
    if (!analysis) return;
    const subagent = event.subagent;
    const matches = (data) =>
      subagent
        ? data?.subagent?.toolCallId === subagent.toolCallId && data.subagent.index === subagent.index
        : !data?.subagent && data?.messageEntryId === event.messageEntryId;
    let owner, hasUI, tui;
    const save = (outcome) => {
      owner.assertCurrent();
      const branch = owner.manager.getBranch?.() || [],
        at = branch.findIndex((e) =>
          subagent
            ? e.type === "message" &&
              e.message?.role === "toolResult" &&
              e.message.toolCallId === (subagent.parentToolCallId ?? subagent.toolCallId)
            : e.id === event.messageEntryId,
        );
      const late = at >= 0 && branch.slice(at + 1).some((e) => e.type === "message");
      const data = record.save({
        ...outcome,
        ...(late && { answerStart: original.trim().split("\n")[0].slice(0, 80) }),
      });
      pi.appendEntry(OUTPUT_ENTRY_TYPE, data); // NEVER sendMessage or replace the assistant's message
      showPreview(data, ctx);
    };
    try {
      owner = scope.capture(ctx);
      const { manager } = owner;
      hasUI = ctx.hasUI;
      tui = hasUI && ctx.mode === "tui";
      owner.assertCurrent();
      if (
        (manager.getBranch?.() || []).some(
          (e) => e.type === "custom" && e.customType === OUTPUT_ENTRY_TYPE && matches(e.data),
        )
      )
        return;
      if ([...active.keys()].some((job) => job.owner.current(ctx) && matches(job))) return;
    } catch {
      return;
    } // An invalidated context: never touch a replacement session.
    // An ordinary turn abort does not invalidate a completed answer.
    const job = createJob(owner, event.signal);
    job.subagent = subagent;
    job.messageEntryId = event.messageEntryId;
    const { signal } = job;
    const { assertCurrent } = owner;
    const show = () => {
      if (!hasUI) return;
      const status = [...active.keys()].findLast((item) => item.status)?.status;
      ctx.ui.setStatus(OUTPUT_ENTRY_TYPE, status);
    };
    const record = job.translation(
      calls,
      subagent ? "subagent" : "output",
      {
        direction: "output",
        original,
        ...(subagent ? { subagent } : { messageEntryId: event.messageEntryId }),
      },
      (retry) => {
        job.status = `${TOOL} · Output: ${retry ?? "translating to Chinese…"}${tui && cancelKey ? ` (${cancelKey} to cancel)` : ""}`;
        show();
      },
    );
    active.set(job, (why) => {
      try {
        if (record.recorded)
          save({ status: "cancelled", error: `Output translation stopped by ${why}. Original answer retained.` });
      } catch {
        /* Never block the change. */
      }
    });
    const done = (async () => {
      try {
        let result = await translateOutput(original, {
          analysis,
          config,
          signal,
          onStart: record.start,
          ...record.completion,
        });
        assertCurrent();
        if (signal.aborted) result = { status: "cancelled", error: "translation cancelled" };
        if (result.status === "skipped") return;
        save(
          result.status === "translated"
            ? { status: "translated", translated: result.text, usage: result.usage }
            : {
                status: result.status,
                error: `Output translation unavailable: ${sentence(result.error)} Original answer retained.`,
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
        active.delete(job);
        if (job.status) {
          try {
            assertCurrent();
            show();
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
    for (const { controller } of active.keys()) controller.abort(new Error("Output translation cancelled"));
    return count;
  };
  scope.onLeave((_ctx, ending) => {
    for (const stopped of active.values()) stopped(ending ? "a reload or shutdown" : "navigation or a session change");
    active.clear();
  });
  handler.invalidate = scope.move;
  handler.dispose = scope.dispose;
  return handler;
}
