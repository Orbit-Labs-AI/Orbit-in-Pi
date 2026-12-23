#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { piCompletion } from "../pi/backend.mjs";
import {
  addUsage,
  askedParts,
  failureDetail,
  fallbackFamily,
  finishTranslation,
  inputLocked,
  loadConfig,
  prepareTranslation,
  reusedTranslation,
  translateOutput,
  translatePrompt,
  validateConfig,
} from "../shared/core.mjs";
import { isMainModule } from "../shared/file-update.mjs";
import { CONTRACT } from "../shared/history.mjs";
import { applySettings } from "./hooks/settings.js";
import {
  checkSession,
  displayRows,
  holdLease,
  link,
  memoryOnly,
  restoreHistory,
  ROW,
  saveResult,
  storage,
  surfaceIds,
  validDisplay,
} from "./records.mjs";

// Thinking at the configured level shares this cap with the translation itself.
const MAX_TOKENS = 32000;

const sessionModel = (value) => (typeof value === "string" && value.trim() ? value.trim() : undefined);

function nativeRequest(model, prepared, part, config) {
  const endMarker = `__TRANSLATION_END_${randomUUID().replaceAll("-", "")}__`;
  return {
    endMarker,
    request: {
      model,
      prompt: part.prompt,
      system: `${prepared.systemPrompt}\nAfter the complete translation, append a newline followed by ${endMarker} exactly once, as the final text.`,
      effort: config.thinkingLevel,
      maxTokens: MAX_TOKENS,
      ...(config.timeoutMs !== null && { timeoutMs: config.timeoutMs }),
    },
  };
}
// Keep request for copies of the plugin that ask one part at a time.
function requestsFor(ticket, model, indexes) {
  const asked = askedParts(ticket.prepared),
    endMarkers = [...ticket.endMarkers];
  const requests = indexes.map((index) => {
    const { endMarker, request } = nativeRequest(model, ticket.prepared, asked[index], ticket.config);
    endMarkers[index] = endMarker;
    return request;
  });
  return {
    status: "prepared",
    requests,
    request: requests[0],
    attemptsRemaining: indexes.map((index) => 2 - (ticket.attempts?.[index] ?? 0)),
    continuation: { ...ticket, endMarkers, pending: indexes },
  };
}

// model.complete does not expose stop reasons. A missing sentinel signals a cut-short reply.
const canRetry = (response) =>
  response?.isAnswered || ["empty-reply", "api-error", "timeout"].includes(response?.reason);
const modelName = (model) => model?.replace(/^claude-code\//, "") ?? "";
function nativeFailure(response, trace) {
  if (response?.isAnswered) {
    const tried = [modelName(trace.fallbackFrom), modelName(trace.model)].filter(Boolean).join(", then ");
    return `Translation incomplete: the reply stopped before its completion marker (${tried})`;
  }
  if (response?.reason === "timeout") return "Translation timed out";
  const reason = ["aborted", "api-error", "empty-reply", "local-error"].includes(response?.reason)
    ? response.reason
    : "unavailable";
  const detail = [
    Number.isInteger(response?.status) && response.status,
    /^[a-z_]{1,40}$/.test(response?.error ?? "") && response.error,
    failureDetail(response?.detail),
  ]
    .filter(Boolean)
    .join(" ");
  return `Claude translation ${reason}${detail && ` (${detail})`}${trace.fallbackFrom ? ` on ${modelName(trace.model)} after ${modelName(trace.fallbackFrom)}` : ""}`;
}

// A worker update may interrupt a version 1 request; finish it as one part.
function upgraded(ticket) {
  if (ticket?.version !== 1 || typeof ticket.prepared?.context?.messages?.[0]?.content?.[0]?.text !== "string")
    return ticket;
  const { context, literals, ...prepared } = ticket.prepared;
  return {
    ...ticket,
    version: 2,
    endMarkers: [ticket.endMarker],
    pending: [0],
    usage: ticket.fallbackUsage,
    prepared: {
      ...prepared,
      systemPrompt: context.systemPrompt,
      parts: [{ prompt: context.messages[0].content[0].text, literals, separator: "" }],
    },
  };
}

function finishNative(input) {
  const ticket = upgraded(input.continuation);
  if (
    ticket?.version !== 2 ||
    ticket.contract !== CONTRACT ||
    ticket.prepared?.status !== "prepared" ||
    ticket.prepared.original !== ticket.trace?.original ||
    ticket.prepared.output !== (ticket.trace?.direction === "output") ||
    !Array.isArray(ticket.pending) ||
    !Array.isArray(ticket.endMarkers) ||
    !ticket.pending.every((index) => /^__TRANSLATION_END_[a-f0-9]{32}__$/.test(ticket.endMarkers[index]))
  )
    throw new Error("Invalid or obsolete translation continuation");
  checkSession(input.sessionId);
  if (input.sessionId !== ticket.trace.sessionId) throw new Error("Session changed while translating");
  const config = validateConfig(ticket.config);
  const persistent = ticket.persistent === true && !memoryOnly();
  const trace = { ...ticket.trace, contract: CONTRACT };
  const store = storage(config, persistent, trace);
  const responses = Array.isArray(input.responses) ? input.responses : [input.response];
  const count = askedParts(ticket.prepared).length;
  const named = (message, index) => (count > 1 ? `${message} (part ${index + 1} of ${count})` : message);
  let result;
  try {
    const replies = [...(ticket.replies ?? [])],
      attempts = [...(ticket.attempts ?? [])],
      retry = [];
    let usage = ticket.usage;
    ticket.pending.forEach((index, at) => {
      const response = responses[at],
        marker = ticket.endMarkers[index];
      attempts[index] = (attempts[index] ?? (trace.fallbackFrom ? 1 : 0)) + (response?.attempts === 2 ? 2 : 1);
      usage = addUsage(usage, response?.usage);
      const text = response?.isAnswered && typeof response.text === "string" ? response.text.trimEnd() : undefined;
      if (text?.endsWith(marker)) {
        replies[index] = text.slice(0, -marker.length).trimEnd();
        if (replies[index].includes(marker)) throw new Error(named("Duplicate completion marker", index));
        if (!replies[index].trim()) retry.push(index);
      } else if (response?.reason === "aborted") result = { status: "cancelled", error: "Claude translation aborted" };
      else if (canRetry(response)) retry.push(index);
      else throw new Error(named(nativeFailure(response, trace), index));
    });
    if (result) return saveResult(result, config, trace, store);
    if (retry.length) {
      const exhausted = retry.find((index) => attempts[index] >= 2);
      const fallback =
        !trace.fallbackFrom &&
        exhausted === undefined &&
        modelName(trace.model) &&
        fallbackFamily(modelName(trace.model));
      if (!fallback) {
        const index = exhausted ?? retry[0],
          response = responses[ticket.pending.indexOf(index)];
        throw new Error(
          named(
            replies[index] === "" ? "Translator returned an empty response" : nativeFailure(response, trace),
            index,
          ),
        );
      }
      return requestsFor(
        {
          ...ticket,
          replies,
          attempts,
          usage,
          trace: { ...ticket.trace, model: `claude-code/${fallback}`, fallbackFrom: trace.model },
        },
        fallback,
        retry,
      );
    }
    result = {
      ...finishTranslation(
        ticket.prepared,
        replies.map((text) => ({ stopReason: "stop", content: [{ type: "text", text }] })),
      ),
      usage,
    };
  } catch (error) {
    result = { status: "failed", error: error.message };
  }
  return saveResult(result, config, trace, store, ticket.row);
}

export async function runBridge(input, { complete, signal } = {}) {
  if (!input || typeof input !== "object") throw new Error("Invalid translation operation");
  if (input.operation === "lease") return holdLease(input, signal);
  if (input.operation === "history") return restoreHistory();
  if (input.operation === "link") return link(input);
  if (input.operation === "rows") return displayRows(input);
  if (input.operation === "ids") return surfaceIds(input);
  if (input.operation === "finish") return finishNative(input);
  const config = validateConfig(applySettings(loadConfig(undefined, "claude"), input.modes));
  const locked = inputLocked();
  if (locked) config.enabled = false;
  const persistent = !memoryOnly();
  if (input.operation === "config") return { status: "config", config, persistent, inputLocked: locked };
  if (!["input", "output", "task-display"].includes(input.operation) || typeof input.text !== "string")
    throw new Error("Invalid translation operation");
  checkSession(input.sessionId);
  const inputDisplay = input.operation === "task-display",
    output = input.operation !== "input";
  // Task previews follow Input but are never submitted or cached.
  if (inputDisplay) config.outputEnabled = config.enabled;
  const model = config.claudeModel ?? sessionModel(input.model);
  const trace = {
    schemaVersion: 2,
    host: "claude-code",
    direction: output ? "output" : "input",
    contract: CONTRACT,
    sessionId: input.sessionId,
    turnId: input.turnId,
    ...(typeof input.lease === "string" && input.lease && { lease: input.lease }),
    requestId: randomUUID(),
    receivedAt: new Date().toISOString(),
    original: input.text,
    source: input.source,
    imageCount: input.imageCount || 0,
    ...(inputDisplay && {
      inputDisplay: true,
      ...(typeof input.submitted === "string" && { submitted: input.submitted }),
    }),
    ...(validDisplay(input.display) && { display: { kind: input.display.kind, id: input.display.id } }),
    ...(typeof input.agentId === "string" && ROW.test(input.agentId) && { agentId: input.agentId }),
    model:
      config.claudeBackend === "pi"
        ? config.model
          ? `${config.provider}/${config.model}`
          : "Pi configured default"
        : model && `claude-code/${model}`,
    thinkingLevel: config.thinkingLevel,
  };
  const store = storage(config, persistent, trace);
  const row = output && typeof input.row === "string" ? input.row : undefined;
  // Explicit replay remains available when automatic reuse is off.
  if (!output && input.replay?.original === input.text) {
    try {
      const prepared = prepareTranslation(input.text, { config });
      if (prepared.status === "skipped") return prepared;
      signal?.throwIfAborted();
      const replay = reusedTranslation(input.text, { get: () => input.replay });
      if (replay) {
        store.record({ status: "started" });
        return saveResult(replay, config, trace, store);
      }
    } catch (error) {
      return saveResult(
        { status: signal?.aborted ? "cancelled" : "failed", error: error.message },
        config,
        trace,
        store,
      );
    }
  }
  if (complete || config.claudeBackend === "pi") {
    const translate = output ? translateOutput : translatePrompt;
    const pi = complete ? { complete } : piCompletion();
    const result = await translate(input.text, {
      config,
      history: store.history,
      complete: pi.complete,
      fallback: pi.fallback,
      signal,
      task: inputDisplay,
      onStart: () => store.record({ status: "started" }),
    });
    if (pi.used?.fallback) Object.assign(trace, { model: pi.used.fallback, fallbackFrom: trace.model });
    return saveResult(result, config, trace, store, row);
  }

  try {
    const prepared = prepareTranslation(input.text, {
      config,
      output,
      split: output && input.parts === true,
      task: inputDisplay,
    });
    if (prepared.status === "skipped") return prepared;
    store.record({ status: "started" });
    signal?.throwIfAborted();
    const reused = !output && reusedTranslation(input.text, store.history);
    if (reused) return saveResult(reused, config, trace, store);
    const asked = askedParts(prepared);
    if (!asked.length) return saveResult(finishTranslation(prepared, []), config, trace, store, row);
    if (!model) {
      throw new Error(
        Object.hasOwn(input, "model")
          ? "No translation model: the session model is unavailable and claudeModel is not set"
          : "The loaded translation mod is out of date: restart Claude Code to load the new version",
      );
    }
    return requestsFor(
      { version: 2, contract: CONTRACT, prepared, config, trace, persistent, endMarkers: [], ...(row && { row }) },
      model,
      asked.map((_, index) => index),
    );
  } catch (error) {
    return saveResult({ status: signal?.aborted ? "cancelled" : "failed", error: error.message }, config, trace, store);
  }
}

if (isMainModule(import.meta.url)) {
  const controller = new AbortController();
  process.once("SIGTERM", () => controller.abort(new Error("Translation cancelled")));
  process.once("SIGINT", () => controller.abort(new Error("Translation cancelled")));
  Promise.resolve()
    .then(() => runBridge(JSON.parse(readFileSync(0, "utf8")), { signal: controller.signal }))
    .then((result) => {
      process.stdout.write(JSON.stringify(result) + "\n");
      if (["failed", "cancelled"].includes(result.status)) process.exitCode = 1;
    })
    .catch((error) => {
      process.stdout.write(JSON.stringify({ status: "failed", error: error.message }) + "\n");
      process.exitCode = 1;
    });
}
