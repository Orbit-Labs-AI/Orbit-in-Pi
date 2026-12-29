import { LANGUAGE_INSTRUCTION, failureDetail, loadConfig, translatePrompt } from "../shared/core.mjs";
import { TOOL } from "../shared/features.mjs";
import { displayText } from "../shared/preview.mjs";
import { unfold } from "../src/kit/prompt.ts";
import { sentence, showPreview } from "./card.mjs";
import { ENTRY_TYPE, deliveredKeys, delivers, inputKey, restoredQueue, sessionHistory } from "./history.mjs";
import { createJob } from "./job.mjs";
import { createScope } from "./scope.mjs";
import { submission, wordsOf } from "./words.mjs";

export { ENTRY_TYPE };
export const QUEUE_KEY = "translation-queue";
const QUEUE_ROWS = 3;

// Pi lists what is in its queue itself, so the rows begin with the first prompt still on its way there.
function queueRows(queued, coming) {
  const rows = [...queued, ...coming];
  if (rows.length <= QUEUE_ROWS) return rows;
  const shown = QUEUE_ROWS - 1;
  const from = coming.length ? Math.min(queued.length, rows.length - shown) : 0;
  return [...rows.slice(from, from + shown), `+${rows.length - shown} more`];
}

export function createInputHandler(
  pi,
  {
    getConfig = () => loadConfig(undefined, "pi"),
    calls,
    scope = createScope(),
    composer,
    parseSkillBlock,
    interruptKey = () => "esc",
    queueWidget = (rows) => rows,
  } = {},
) {
  let earlier,
    heldCount = 0;
  const held = (ctx) => composer?.held(ctx) ?? [];
  const active = new Set();
  const stores = new Map();
  let waiting = [],
    delivered = [],
    starts = new WeakMap();
  const seen = new WeakSet();
  const current = (item, ctx) => item.owner.current(ctx);
  // Without a run of its own to stop, Escape is about the prompt.
  const editable = (job, ctx) => !job.returned && (job.idle || ctx.isIdle?.() === true);
  const showQueue = (ctx) => {
    try {
      if (!ctx.hasUI || ctx.mode !== "tui") return;
      const first = (text) => displayText(text.trimStart().split("\n", 1)[0]);
      const next = held(ctx);
      heldCount = next.length;
      const queued = waiting
        .filter((item) => item.queued && !item.ambiguous && current(item, ctx))
        .map((item) => `Queued: ${first(item.data.original)}`);
      const coming = [...active]
        .filter((job) => !job.returned)
        .map((job) => {
          const translating = editable(job, ctx) ? "Translating · " + interruptKey() + " to edit" : "Translating";
          return `${job.retry ?? (job.started ? translating : "Next")}: ${first(job.text)}`;
        })
        .concat(next.map((text) => `Next: ${first(text)}`));
      const rows = queueRows(queued, coming);
      ctx.ui.setWidget(QUEUE_KEY, rows.length ? queueWidget(rows) : undefined, { placement: "aboveEditor" });
    } catch {
      /* Display only. */
    }
  };
  // Pi puts the queue in the editor before aborting a run. Unfinished translations belong between it and the draft.
  const restoreDraft = (ctx, jobs = []) => {
    try {
      if (ctx.mode !== "tui" || !ctx.hasUI || !ctx.ui.setEditorText) return;
      const dequeued = waiting.length && !ctx.hasPendingMessages();
      if (!dequeued && !jobs.length) return;
      const before = ctx.ui.getEditorText();
      const { text, through, remaining } = dequeued
        ? restoredQueue(before, waiting, (item) => current(item, ctx))
        : { text: before, through: 0, remaining: waiting };
      // A prompt that failed on its way into a run leaves the ones after it alone.
      const next = jobs.some((job) => job.idle || job.signal.aborted) ? held(ctx) : [];
      const draft = jobs.length
        ? [text.slice(0, through), ...jobs.map((job) => job.text), ...next, text.slice(through ? through + 2 : 0)]
            .filter((part) => part.trim())
            .join("\n\n")
        : text;
      if (draft !== before) ctx.ui.setEditorText(draft);
      waiting = remaining;
      next.length = 0;
      for (const job of jobs) job.returned = true;
      if (draft !== before) showQueue(ctx);
    } catch {
      /* A stale editor cannot block cancellation. */
    }
  };
  const prune = (ctx) => {
    waiting = waiting.filter((item) => current(item, ctx));
    // By message_start Pi has removed the delivered item. Check queue presence only before input.
    if (ctx.hasPendingMessages?.() === false && ctx.isIdle?.() !== false) waiting = [];
  };
  const bypass = (event, ctx) => {
    const key = inputKey(event.text, event.images);
    for (const item of waiting) if (item.key === key) item.ambiguous = true;
    try {
      // A bypassed occurrence must not inherit a later translation with identical text.
      waiting.push({ key, ambiguous: true, owner: scope.capture(ctx), readyAt: Date.now() });
    } catch {
      /* A preflight bypass needs neither config nor a live session. */
    }
    return { action: "continue" };
  };
  // Start the model calls together. Only returning to Pi has to wait, even for English or a cache hit.
  const handler = (event, ctx) => {
    // A message of another extension is not the user's: it waits for none of their prompts, and holds none up.
    if (event.source === "extension") return bypass(event, ctx);
    const result = handle(event, ctx, earlier);
    earlier = result;
    void result.then(() => {
      if (earlier === result) earlier = undefined;
    });
    return result;
  };
  const handle = async (event, ctx, before) => {
    const receivedAt = new Date().toISOString();
    const branch = scope.signal;
    let job, record;
    const assertCurrent = () => job.owner.assertCurrent();
    const saveOutcome = (outcome) => {
      const data = record.save(outcome);
      // Failures have no user row to wait for.
      if (data.status !== "translated") pi.appendEntry(ENTRY_TYPE, data);
      return data;
    };
    const takeBack = () => {
      if (job.returned) return;
      const stopped = (other) => other.signal.aborted && !other.returned;
      restoreDraft(ctx, job.signal?.aborted ? [...active].filter(stopped) : [job]);
    };
    const fail = (status, reason) => {
      let error = "Prompt NOT sent: " + sentence(reason);
      try {
        assertCurrent();
        // Pi goes on to print the answer before this one, so a script can only tell by the exit code.
        if (!ctx.hasUI) process.exitCode = 1;
        takeBack();
        if (job.returned) error += " It is back in the editor.";
        showPreview(saveOutcome({ status, error }), ctx);
      } catch {
        // The card itself can fail, for example if the journal is not writable.
        try {
          assertCurrent();
          if (ctx.hasUI) ctx.ui.notify(error, "warning");
          else process.stderr.write(`[${TOOL}] ${error}\n`);
        } catch {
          /* A replaced UI must never let the original through Pi's fail-open input hook. */
        }
      }
      return { action: "handled" };
    };

    try {
      if (waiting.length) prune(ctx);
      const prompt = handler.nested?.(ctx, event) ? undefined : unfold(event.text);
      const input = prompt && wordsOf(pi, prompt, ctx);
      if (input || (before && prompt)) {
        job = createJob(scope.capture(ctx), ctx.signal);
        job.text = prompt.typed;
        job.idle = !event.streamingBehavior;
        active.add(job);
      }
      if (!input) {
        if (job) showQueue(ctx);
        if (before) await before;
        if (branch.aborted) return { action: "handled" };
        if (!job?.signal.aborted) return bypass(event, ctx);
        takeBack();
        return { action: "handled" };
      }
      assertCurrent();
      record = job.translation(
        calls,
        "input",
        {
          receivedAt,
          source: event.source,
          streamingBehavior: event.streamingBehavior ?? null,
          original: job.text,
          imageCount: event.images?.length ?? 0,
        },
        (retry) => {
          if (job.started && job.retry === retry) return;
          job.started = true;
          job.retry = retry;
          showQueue(ctx);
        },
      );
      const config = getConfig(ctx);
      const history = config.cacheEnabled
        ? sessionHistory(ctx, stores, (error) => {
            try {
              if (ctx.hasUI)
                ctx.ui.notify(
                  `${TOOL}: translation cache unavailable (${failureDetail(error?.message)}); prompts still translate.`,
                  "warning",
                );
            } catch {
              /* No UI. */
            }
          })
        : undefined;
      const signal = job.signal;
      const { names, completion } = record;
      let result = await translatePrompt(input.words, {
        spans: input.spans,
        config,
        history:
          history && input.prefix
            ? {
                get() {
                  const saved = history.get(job.text);
                  if (saved?.translated?.startsWith(input.prefix))
                    return { ...saved, translated: saved.translated.slice(input.prefix.length) };
                },
              }
            : history,
        source: event.source,
        signal,
        onStart: record.start,
        ...completion,
      });
      if (before && !job.started) showQueue(ctx);
      if (before) await before;
      assertCurrent();
      if (signal.aborted)
        result = {
          status: "cancelled",
          error: !job.controller.signal.aborted
            ? "the run stopped while it was being translated."
            : "translation cancelled.",
        };
      if (result.status === "skipped") return bypass(event, ctx);
      if (result.status === "cancelled" || result.status === "failed")
        return fail(result.status, result.error || "translation cancelled.");
      names.model ??= result.model;
      names.thinkingLevel ??= result.thinkingLevel;
      const { translated, submitted, sent, expanded } = submission(prompt, input, result.text, config, parseSkillBlock);
      const data = saveOutcome({
        status: "translated",
        translated,
        submitted,
        languageInstruction: config.appendLanguageInstruction,
        reused: result.reused === true,
        cachedFrom: result.cachedFrom,
        usage: result.usage,
      });
      history?.put(data);
      const key = inputKey(sent, event.images);
      const matches = waiting.filter((item) => item.key === key);
      // Pi exposes no queue item ID. Hide ambiguous originals rather than guessing.
      const ambiguous = matches.some((item) => item.ambiguous || item.data?.original !== data.original);
      if (ambiguous) for (const item of matches) item.ambiguous = true;
      const queued = ctx.isIdle ? !ctx.isIdle() : Boolean(event.streamingBehavior);
      waiting.push({ key, sent, expanded, data, ambiguous, queued, owner: job.owner, readyAt: Date.now() });
      return {
        action: "transform",
        text: sent,
        images: event.images,
        // The expander must tell the added instruction from the last reply's comment before the card exists.
        ...(config.appendLanguageInstruction && { languageInstruction: LANGUAGE_INSTRUCTION }),
      };
    } catch (error) {
      if (before) await before;
      const reason = failureDetail(error?.message);
      return fail("failed", `translation failed${reason && ` (${reason})`}.`);
    } finally {
      active.delete(job);
      if (!branch.aborted && (job?.started || event.streamingBehavior)) showQueue(ctx);
    }
  };
  // message_end precedes persistence. Flush only at a later ordered event.
  handler.flush = (ctx) => {
    const batch = delivered;
    delivered = [];
    for (const item of batch) {
      try {
        if (!current(item, ctx)) continue;
        const branch = ctx.sessionManager.getBranch();
        const anchor = item.leaf === null ? -1 : branch.findIndex((entry) => entry.id === item.leaf);
        if (item.leaf !== null && anchor < 0) continue;
        const rows = branch.slice(anchor + 1).filter((entry) => entry.type === "message");
        const row = rows.find((entry) => entry.message === item.message);
        if (!row || row !== rows.at(-1) || row.message.role !== "user" || !delivers(row.message.content, item))
          continue;
        const data = { ...item.data, userMessageId: row.id, deliveredAt: new Date().toISOString() };
        pi.appendEntry(ENTRY_TYPE, data);
        showPreview(data, ctx);
      } catch {
        // Submission already happened: a display error is NOT "Prompt NOT sent".
        try {
          if (current(item, ctx)) {
            const warning =
              "Prompt sent; original display unavailable." +
              (item.data.traceFile ? " See the local translation trace." : "");
            if (ctx.hasUI) ctx.ui.notify(warning, "warning");
            else process.stderr.write(`[Translator] ${warning}\n`);
          }
        } catch {
          /* Stale context or unavailable UI; never affect the turn. */
        }
      }
    }
  };
  handler.messageStart = (event, ctx) => {
    handler.flush(ctx);
    const message = event.message;
    if (message?.role !== "user" || seen.has(message)) return;
    seen.add(message);
    try {
      waiting = waiting.filter((item) => current(item, ctx));
      const keys = deliveredKeys(message.content, waiting);
      const index = waiting.findIndex((item) => keys.includes(item.key) && message.timestamp >= item.readyAt);
      if (index < 0) return;
      // An apparent image note may also be part of another prompt.
      if (
        waiting.some(
          (item) => keys.includes(item.key) && item.key !== waiting[index].key && message.timestamp >= item.readyAt,
        )
      ) {
        for (const item of waiting) if (keys.includes(item.key)) item.ambiguous = true;
      }
      const [item] = waiting.splice(index, 1);
      if (!item.ambiguous) starts.set(message, { ...item, message, leaf: ctx.sessionManager.getLeafId() });
      showQueue(ctx);
    } catch {
      /* Invalidated contexts cannot publish a stale original. */
    }
  };
  handler.messageEnd = (event) => {
    const item = starts.get(event.message);
    if (!item) return;
    starts.delete(event.message);
    if (delivers(event.message.content, item)) delivered.push(item);
  };
  handler.afterKey = (ctx) => {
    if (!active.size && !waiting.length) return;
    const branch = scope.signal;
    setImmediate(() => {
      if (branch.aborted) return;
      if (waiting.length) restoreDraft(ctx);
      if (!active.size) return;
      composer?.runCommands(ctx);
      if (held(ctx).length !== heldCount) showQueue(ctx);
    });
  };
  handler.started = (_event, ctx) => {
    // Pi's main loop takes no further prompt until the run of its own is over. After any other prompt it goes on by itself.
    if (waiting.some(({ data, queued }) => data && !queued && !data.streamingBehavior)) void composer?.steer(ctx);
  };
  handler.takeBack = (ctx) => {
    if (![...active].some((job) => editable(job, ctx))) return false;
    handler.cancel(ctx);
    return true;
  };
  handler.settled = (_event, ctx) => {
    handler.flush(ctx);
    restoreDraft(ctx);
    try {
      if (!ctx.hasPendingMessages()) waiting = [];
    } catch {
      waiting = [];
    }
    showQueue(ctx);
  };
  handler.cancel = (ctx) => {
    const jobs = [...active].filter((job) => !job.controller.signal.aborted);
    for (const job of jobs) job.controller.abort(new Error("Prompt translation cancelled"));
    if (ctx) restoreDraft(ctx, jobs);
    return jobs.length;
  };
  scope.onLeave((ctx, ending) => {
    handler.cancel(ctx);
    earlier = undefined;
    active.clear();
    waiting = [];
    delivered = [];
    starts = new WeakMap();
    if (ctx) showQueue(ctx);
    if (ending) stores.clear();
  });
  handler.invalidate = scope.move;
  handler.dispose = scope.dispose;
  return handler;
}
