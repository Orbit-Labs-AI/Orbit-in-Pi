import { randomBytes, randomUUID } from "node:crypto";
import {
  addUsage,
  failureDetail,
  loadConfig,
  responseText,
  submittedPrompt,
  translateOutput,
  translatePrompt,
} from "../shared/core.mjs";
import { compactStatus, TOOL } from "../shared/features.mjs";
import { CONTRACT } from "../shared/history.mjs";
import { needsTranslation } from "../shared/literals.mjs";
import { showPreview } from "./card.mjs";
import { createParentHandoff, hasHandoffAnchor } from "./handoff.mjs";
import { sessionHistory } from "./history.mjs";
import { translationModel, translationOptions } from "./model.mjs";
import { waitForOutputDisplay } from "./output.mjs";
import { createTraceWriter } from "./trace.mjs";

export const SUBAGENT_INPUT_ENTRY_TYPE = "subagent-input-translation";
const MAX_PARALLEL_TASKS = 8;
const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const keys = (value, allowed) => Object.keys(value).every((key) => allowed.includes(key));
const item = (value) =>
  object(value) &&
  typeof value.agent === "string" &&
  value.agent.trim() &&
  typeof value.task === "string" &&
  value.task.trim() &&
  (value.cwd === undefined || typeof value.cwd === "string");

// Reject unknown task shapes rather than guessing which fields carry prompts.
export function subagentTasks(input) {
  if (!object(input) || !keys(input, ["agent", "task", "tasks", "chain", "cwd", "agentScope", "confirmProjectAgents"]))
    return;
  const modes = [
    input.agent !== undefined || input.task !== undefined,
    input.tasks !== undefined,
    input.chain !== undefined,
  ];
  if (modes.filter(Boolean).length !== 1) return;
  if (input.cwd !== undefined && typeof input.cwd !== "string") return;
  if (input.agentScope !== undefined && !["user", "project", "both"].includes(input.agentScope)) return;
  if (input.confirmProjectAgents !== undefined && typeof input.confirmProjectAgents !== "boolean") return;
  if (modes[0]) return item(input) ? { mode: "single", tasks: [input] } : undefined;
  const mode = modes[1] ? "parallel" : "chain",
    tasks = input[modes[1] ? "tasks" : "chain"];
  if (
    !Array.isArray(tasks) ||
    !tasks.length ||
    (mode === "parallel" && tasks.length > MAX_PARALLEL_TASKS) ||
    !Array.from(tasks).every((task) => item(task) && keys(task, ["agent", "task", "cwd"]))
  )
    return;
  return { mode, tasks };
}

const previousCount = (text) => text.split("{previous}").length - 1;

// Keep {previous} intact without changing the cache key or recorded task.
function preservePrevious(complete) {
  return async (context, options) => {
    const source = context.messages[0].content[0].text;
    if (!source.includes("{previous}")) return complete(context, options);
    let prefix;
    do prefix = `__PT_${randomBytes(4).toString("hex")}_`;
    while (source.includes(prefix));
    const tokens = [];
    const text = source.replace(/\{previous\}/g, () => {
      const token = `${prefix}${tokens.length}__`;
      tokens.push(token);
      return token;
    });
    const response = await complete(
      { ...context, messages: [{ ...context.messages[0], content: [{ type: "text", text }] }] },
      options,
    );
    if (response?.stopReason !== "stop") return response;
    let restored = responseText(response);
    for (const token of tokens) {
      if (restored.split(token).length !== 2) throw new Error(`${TOOL} changed a subagent {previous} placeholder`);
      restored = restored.replace(token, () => "{previous}");
    }
    if (restored.includes(prefix)) throw new Error("Unrecognized subagent translation marker");
    return { ...response, content: [{ type: "text", text: restored }] };
  };
}

// Only public final answers qualify, never tool results, stderr or private reasoning.
export function subagentAnswers(details) {
  if (!object(details) || !["single", "parallel", "chain"].includes(details.mode) || !Array.isArray(details.results))
    return [];
  if (details.mode === "single" && details.results.length !== 1) return [];
  return details.results.flatMap((result, index) => {
    if (
      !item(result) ||
      result.exitCode !== 0 ||
      !Array.isArray(result.messages) ||
      (result.stopReason !== undefined && !["stop", "length"].includes(result.stopReason))
    )
      return [];
    const message = result.messages.findLast((message) => message?.role === "assistant");
    if (
      !message ||
      !["stop", "length"].includes(message.stopReason) ||
      !Array.isArray(message.content) ||
      message.content.some((part) => part?.type === "toolCall")
    )
      return [];
    const content = message.content
      .filter((part) => part?.type === "text" && typeof part.text === "string")
      .map((part) => ({ type: "text", text: part.text }));
    if (!content.length) return [];
    return [
      {
        message: { role: "assistant", stopReason: message.stopReason, content },
        subject: { mode: details.mode, index, agent: result.agent },
      },
    ];
  });
}

export function createSubagentHandler(pi, output, { getConfig = () => loadConfig(undefined, "pi"), usage } = {}) {
  let generation = 0,
    disposed = false;
  const inputs = new Set(),
    outputs = new Set(),
    stores = new Map();
  const handoff = createParentHandoff();
  const capture = (ctx) => ({
    owner: generation,
    manager: ctx.sessionManager,
    sessionId: ctx.sessionManager.getSessionId(),
    controller: new AbortController(),
  });
  const assertCurrent = (job, ctx) => {
    if (
      disposed ||
      job.owner !== generation ||
      ctx.sessionManager !== job.manager ||
      job.manager.getSessionId() !== job.sessionId
    ) {
      throw new Error("Session changed while translating subagents");
    }
  };
  const warn = (ctx, text) => {
    try {
      if (ctx.hasUI) ctx.ui.notify(text, "warning");
      else process.stderr.write(`[${TOOL}] ${text}\n`);
    } catch {
      /* Display only. */
    }
  };
  const handler = {
    async toolCall(event, ctx) {
      if (event.toolName !== "subagent") return;
      let job, signal, writer, trace, modelName, fallbackFrom, thinkingLevel;
      const staged = [];
      const save = (outcome) => {
        assertCurrent(job, ctx);
        const data = {
          ...trace,
          ...outcome,
          model: modelName,
          ...(fallbackFrom && { fallbackFrom }),
          thinkingLevel,
          completedAt: new Date().toISOString(),
        };
        writer.append(data);
        return data;
      };
      try {
        const plan = subagentTasks(event.input);
        if (plan?.mode === "chain" && plan.tasks.some(({ task }) => !hasHandoffAnchor(task, true))) {
          job = capture(ctx);
          assertCurrent(job, ctx);
          if (getConfig(ctx).enabled)
            throw new Error(
              "Chain tasks containing {previous} need fixed non-whitespace task text outside the placeholder",
            );
        }
        if (
          plan &&
          !plan.tasks.some(({ task }) => needsTranslation(task) || needsTranslation(task, { output: true, task: true }))
        ) {
          handoff.prepare(event.toolCallId, plan);
          return;
        }
        job = capture(ctx);
        assertCurrent(job, ctx);
        const config = getConfig(ctx);
        if (!config.enabled) {
          if (plan) handoff.prepare(event.toolCallId, plan);
          return;
        }
        if (!plan)
          throw new Error(
            `Unsupported subagent parameters; expected single task, tasks[] (1–${MAX_PARALLEL_TASKS} tasks) or chain[] from the Pi subagent example`,
          );
        inputs.add(job);
        signal = AbortSignal.any([job.controller.signal, ctx.signal].filter(Boolean));
        const history = config.cacheEnabled
          ? sessionHistory(ctx, stores, () =>
              warn(ctx, `${TOOL}: subagent input cache unavailable; tasks still translate.`),
            )
          : undefined;
        const safeHistory = history && {
          get: (text) => {
            const cached = history.get(text);
            return typeof cached?.translated === "string" && previousCount(text) === previousCount(cached.translated)
              ? cached
              : undefined;
          },
        };
        const translated = [];
        for (const [index, task] of plan.tasks.entries()) {
          assertCurrent(job, ctx);
          signal.throwIfAborted();
          trace = undefined;
          modelName = fallbackFrom = thinkingLevel = undefined;
          // Replaying the same invocation must not translate its English a second time.
          const prior = job.manager
            .getBranch?.()
            .findLast(
              (entry) =>
                entry.type === "custom" &&
                entry.customType === SUBAGENT_INPUT_ENTRY_TYPE &&
                entry.data?.status === "translated" &&
                !entry.data.displayError &&
                entry.data.subagent?.toolCallId === event.toolCallId &&
                entry.data.subagent.index === index &&
                entry.data.subagent.mode === plan.mode &&
                entry.data.subagent.agent === task.agent &&
                typeof entry.data.submitted === "string" &&
                [entry.data.original, entry.data.submitted].includes(task.task),
            )?.data;
          if (prior) {
            translated.push(prior.submitted);
            continue;
          }
          const start = () => {
            assertCurrent(job, ctx);
            writer = createTraceWriter(job.manager);
            trace = {
              schemaVersion: 2,
              contract: CONTRACT,
              requestId: randomUUID(),
              source: "subagent",
              direction: "input",
              original: task.task,
              receivedAt: new Date().toISOString(),
              traceFile: writer.path,
              subagent: {
                toolCallId: event.toolCallId,
                ...(event.parentToolCallId && { parentToolCallId: event.parentToolCallId }),
                mode: plan.mode,
                index,
                agent: task.agent,
              },
            };
            writer.append({ ...trace, status: "started" });
          };
          const ask = (fallback) =>
            preservePrevious(async (context, { config, signal }) => {
              assertCurrent(job, ctx);
              signal.throwIfAborted();
              const model = translationModel(ctx, config, fallback),
                options = translationOptions(model, config, signal);
              if (fallback) fallbackFrom ??= modelName;
              if (fallback || !fallbackFrom)
                [modelName, thinkingLevel] = [`${model.provider}/${model.id}`, options.reasoning ?? "off"];
              if (ctx.hasUI)
                ctx.ui.setStatus(
                  SUBAGENT_INPUT_ENTRY_TYPE,
                  `${compactStatus(config, { translating: "input" })} (subagent tasks)`,
                );
              return usage
                ? usage.complete(ctx, model, context, options, "subagent")
                : ctx.modelRegistry.streamSimple(model, context, options).result();
            });
          const result = await translatePrompt(task.task, {
            config,
            history: safeHistory,
            source: "subagent",
            signal,
            onStart: start,
            complete: ask(false),
            fallback: ask(true),
          });
          assertCurrent(job, ctx);
          signal.throwIfAborted();
          if (!["skipped", "translated"].includes(result.status))
            throw new Error(result.error || "Subagent task translation failed");
          const reverse = needsTranslation(task.task, { output: true, task: true });
          if (result.status === "skipped" && !reverse) {
            translated.push(task.task);
            continue;
          }
          if (previousCount(task.task) !== previousCount(result.text))
            throw new Error(`${TOOL} changed a subagent {previous} placeholder`);
          modelName ??= result.model;
          thinkingLevel ??= result.thinkingLevel;
          const submitted = result.status === "translated" ? submittedPrompt(result.text, config) : task.task;
          if (!trace) start();
          const outcome = {
            status: "translated",
            translated: result.text,
            submitted,
            languageInstruction: result.status === "translated" && config.appendLanguageInstruction,
            reused: result.reused === true,
            cachedFrom: result.cachedFrom,
            usage: result.usage,
          };
          // The Chinese preview is not an English prompt cache entry.
          if (result.status === "translated") history?.put(save(outcome));
          let displayText = task.task,
            displayError;
          if (reverse) {
            const preview = await translateOutput(task.task, {
              config: { ...config, outputEnabled: true },
              task: true,
              signal,
              complete: ask(false),
              fallback: ask(true),
            });
            assertCurrent(job, ctx);
            signal.throwIfAborted();
            if (preview.status === "translated" && previousCount(task.task) === previousCount(preview.text)) {
              displayText = preview.text;
              outcome.usage = addUsage(outcome.usage, preview.usage);
            } else {
              displayText = undefined;
              displayError = `Chinese task preview unavailable: ${preview.error || "invalid chain operator"}. English task retained.`;
            }
          }
          const data = save({ ...outcome, displayText, ...(displayError && { displayError }) });
          staged.push(data);
          translated.push(submitted);
          trace = undefined;
        }
        assertCurrent(job, ctx);
        signal.throwIfAborted();
        // Record every original before committing the batch; no partial dispatch on failure.
        for (const data of staged) {
          pi.appendEntry(SUBAGENT_INPUT_ENTRY_TYPE, data);
          showPreview(data, ctx);
        }
        if (plan.mode === "single") event.input.task = translated[0];
        else
          event.input[plan.mode === "parallel" ? "tasks" : "chain"] = plan.tasks.map((task, index) => ({
            ...task,
            task: translated[index],
          }));
        handoff.prepare(event.toolCallId, subagentTasks(event.input));
      } catch (error) {
        handoff.finish(event.toolCallId);
        const reason = `Subagent NOT dispatched: ${failureDetail(error?.message) || "translation failed"}.`;
        try {
          assertCurrent(job, ctx);
          if (trace) {
            const data = save({ status: signal?.aborted ? "cancelled" : "failed", error: reason });
            pi.appendEntry(SUBAGENT_INPUT_ENTRY_TYPE, data);
            showPreview(data, ctx);
          } else warn(ctx, reason);
        } catch {
          /* Stale context/storage/UI must never turn failure into dispatch. */
        }
        return { block: true, reason };
      } finally {
        inputs.delete(job);
        try {
          if (job) {
            assertCurrent(job, ctx);
            if (!inputs.size && ctx.hasUI) ctx.ui.setStatus(SUBAGENT_INPUT_ENTRY_TYPE, undefined);
          }
        } catch {
          /* Stale UI. */
        }
      }
    },
    async toolEnd(event, ctx) {
      if (event.toolName !== "subagent") return;
      handoff.finish(event.toolCallId);
      let job;
      try {
        const answers = subagentAnswers(event.result?.details);
        if (!answers.length) return;
        job = capture(ctx);
        assertCurrent(job, ctx);
        if (
          [...outputs].some(
            (other) =>
              other.manager === job.manager &&
              other.sessionId === job.sessionId &&
              other.owner === job.owner &&
              other.toolCallId === event.toolCallId,
          )
        )
          return;
        job.toolCallId = event.toolCallId;
        outputs.add(job);
        // A parent abort must not discard already completed reports.
        const signal = job.controller.signal;
        const done = (async () => {
          try {
            for (const { message, subject } of answers) {
              assertCurrent(job, ctx);
              signal.throwIfAborted();
              await output.subagent(
                message,
                {
                  ...subject,
                  toolCallId: event.toolCallId,
                  ...(event.parentToolCallId && { parentToolCallId: event.parentToolCallId }),
                },
                ctx,
                signal,
              );
            }
          } catch {
            /* Cancelled or invalidated: do not start another answer. */
          } finally {
            outputs.delete(job);
          }
        })();
        // A one-shot process must wait for every display, even after an interrupt.
        await (ctx.hasUI ? waitForOutputDisplay(done, ctx) : done);
      } catch {
        outputs.delete(job); /* Observation only: never affect the model-visible tool result. */
      }
    },
    cancel() {
      const counts = { inputs: inputs.size, outputs: outputs.size };
      for (const job of [...inputs, ...outputs]) job.controller.abort(new Error("Subagent translation cancelled"));
      return counts;
    },
    invalidate() {
      generation++;
      handoff.clear();
      handler.cancel();
    },
    dispose() {
      handler.invalidate();
      disposed = true;
      stores.clear();
    },
  };
  return handler;
}
