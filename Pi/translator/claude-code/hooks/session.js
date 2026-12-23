import {
  compactStatus,
  DEFAULTS,
  FEATURES,
  featureState,
  FIELDS,
  LOCKED,
  modeValue,
  noticeTitle,
  THINKING_LEVELS,
  TOOL,
} from "./features.js";
import { createRecall } from "./recall.js";
import { applySettings, HELP, modelSetting, parseCommand, summary } from "./settings.js";
import { member, serialized, abortable, readRecall, writeRecall, readMemory, writeMemory } from "./state.js";

let bridgePath;
export function useWorker(path) {
  bridgePath = path;
}

export const SETTINGS_PANE = "translation-settings";
// Queue button presses so every one starts from the last committed value.
const NEXT = Symbol("next");
const MODEL_CYCLE = ["follow", "haiku", "sonnet", "opus"];
const following = (cycle, value) => cycle[(cycle.indexOf(value) + 1) % cycle.length];
export const memoryModes = new Map();
const modeUpdates = new Map();
const recallUpdates = new Map();
const paneMessages = new Map();
const active = new Map();
let visible = { ...DEFAULTS };
let visibleLocked = false;
let visibleSessionId;
export const recalls = new Map();
export const recallFor = (sessionId) => {
  if (!recalls.has(sessionId)) recalls.set(sessionId, createRecall());
  return recalls.get(sessionId);
};
export async function rememberRecall($, sessionId, data) {
  const record = {
    original: data.original,
    translated: data.translated,
    submitted: data.submitted,
    requestId: data.requestId,
    model: data.model,
    thinkingLevel: data.thinkingLevel,
  };
  recallFor(sessionId).remember(record);
  try {
    await serialized(recallUpdates, sessionId, async () => {
      const { value } = await readRecall($, member(sessionId));
      const records = (Array.isArray(value) ? value : []).filter((entry) => entry.requestId !== record.requestId);
      await writeRecall($, member(sessionId), [...records, record].slice(-250));
    });
  } catch {
    /* The prompt history keeps the typed text whether or not these pairs are kept. */
  }
}
// Only an empty-to-draft transition may be a rewind. Never overwrite a person’s edits.
export const drafts = new Map();
export let ownFill;
async function restoreOriginal($, sessionId) {
  const recall = recallFor(sessionId);
  if (!recall.hasEnglish()) return;
  const { text } = await $.prompt.read();
  const record = recall.originalOf(text);
  if (!record) return;
  ownFill = record.original;
  try {
    await $.prompt.fill({ text: record.original, mode: "replace" });
  } finally {
    ownFill = undefined;
  }
}
export const inSessionQueue = (sessionId, run) => serialized(modeUpdates, sessionId, run);
export async function modesFor($, sessionId) {
  if ((await $.env.get("TRANSLATOR_NO_PERSIST")) !== "1") return (await $.store.get(`modes:${sessionId}`)) || {};
  // $.state survives reloads without persisting to disk.
  if (!memoryModes.has(sessionId)) {
    const { value } = await readMemory($, member(sessionId));
    if (!memoryModes.has(sessionId)) memoryModes.set(sessionId, value && typeof value === "object" ? value : {});
  }
  return memoryModes.get(sessionId);
}
// Resolve the worker from the active plugin, not another installation.
export async function workerFile($) {
  if (!bridgePath) {
    let root;
    try {
      root = $.plugin.root;
    } catch {
      /* A host without $.plugin: the installed link below. */
    }
    bridgePath =
      typeof root === "string" && root
        ? `${root.replace(/\/+$/, "")}/bridge.mjs`
        : `${await $.env.get("HOME")}/.agents/hooks/translator/claude-code/bridge.mjs`;
  }
  return bridgePath;
}
const WORKER_CALL_MS = 125000;
export async function invoke($, payload, signal, timeoutMs = WORKER_CALL_MS) {
  if (signal?.aborted) throw new Error("Translation cancelled");
  const file = await workerFile($),
    input = JSON.stringify(payload);
  let stdout, exitCode;
  if (!signal) {
    const result = await $.process.run(["node", file], { stdin: input, timeoutMs });
    if (result.isStdoutTruncated) throw new Error("Translation worker output was truncated");
    ({ stdout, exitCode } = result);
  } else {
    // Only process.spawn can follow the translation’s own cancellation signal.
    const stream = $.process.spawn({ argv: ["node", file], input });
    stream.result.catch(() => {});
    const stop = new AbortController();
    const close = () => {
      void stream.return().catch(() => {});
    };
    const abort = () => stop.abort();
    signal.addEventListener("abort", abort, { once: true });
    stop.signal.addEventListener("abort", close, { once: true });
    stdout = "";
    let ended = false;
    try {
      if (signal.aborted) stop.abort();
      while (true) {
        const chunk = await abortable(stream.next(), stop.signal);
        if (chunk.done) {
          exitCode = chunk.value.code;
          ended = true;
          break;
        }
        if (chunk.value.stream === "stdout") stdout += chunk.value.text;
        // Long answers may outgrow the host’s default output buffer.
        if (stdout.length > 4 * 1024 * 1024 + 8 * input.length)
          throw new Error("Translation worker output exceeded its limit");
      }
    } finally {
      signal.removeEventListener("abort", abort);
      stop.signal.removeEventListener("abort", close);
      if (!ended) close();
    }
  }
  if (signal?.aborted) throw new Error("Translation cancelled");
  const result = JSON.parse(stdout);
  if (result.data?.sessionId && result.data.sessionId !== payload.sessionId)
    throw new Error("Session changed while translating");
  if (exitCode !== 0 && !["failed", "cancelled"].includes(result.status)) throw new Error("Translation worker failed");
  return result;
}
async function completeAll($, requests, signal, budgets, remaining) {
  const responses = [];
  let next = 0;
  const ask = async (request, budget, attempts = 1) => {
    try {
      const response = await abortable($.model.complete(request, { signal }), signal);
      return {
        ...response,
        ...(response?.reason === "aborted" && request.timeoutMs > 0 && !signal?.aborted && { reason: "timeout" }),
        attempts,
      };
    } catch (error) {
      // A local cap rejection made no provider call.
      const limit = Number(/can produce in one reply \((\d+)\)/.exec(error?.message ?? "")?.[1]);
      if (attempts < budget && limit > 0 && limit < request.maxTokens && !signal?.aborted)
        return ask({ ...request, maxTokens: limit }, budget, attempts + 1);
      return {
        isAnswered: false,
        reason: signal?.aborted ? "aborted" : "local-error",
        detail: String(error?.message ?? ""),
        attempts,
      };
    }
  };
  const work = async () => {
    for (let index = next++; index < requests.length; index = next++)
      responses[index] = await ask(requests[index], Math.min(remaining, budgets?.[index] ?? remaining));
  };
  await Promise.all(Array.from({ length: Math.min(4, requests.length) }, work));
  return responses;
}
export async function worker($, input, signal, onAsk) {
  const moved = async () => input.operation !== "output" && (await $.session.id()) !== input.sessionId;
  try {
    let result = await invoke($, { ...input, parts: true }, signal);
    for (let rounds = 0; result.status === "prepared"; rounds++) {
      if (rounds === 2) throw new Error("Translation worker unexpectedly requested another completion");
      if (signal?.aborted || (await moved())) return { status: "cancelled" };
      onAsk?.();
      const responses = await completeAll(
        $,
        Array.isArray(result.requests) ? result.requests : [result.request],
        signal,
        result.attemptsRemaining,
        2 - rounds,
      );
      // Never finish or cache a late success after cancellation.
      if (signal?.aborted || (await moved())) return { status: "cancelled" };
      result = await invoke(
        $,
        { operation: "finish", sessionId: input.sessionId, continuation: result.continuation, responses },
        signal,
      );
    }
    return result;
  } catch (error) {
    if (signal?.aborted) return { status: "cancelled", error: "Translation cancelled" };
    throw error;
  }
}
function redraw($) {
  $.ui.invalidate("ui.render");
}
// A session change stops prompts, not the display of completed replies.
function cancelOtherSessions(sessionId) {
  for (const [id, tasks] of active)
    if (id !== sessionId) for (const task of tasks) if (task.direction === "input") task.stop.abort();
}
// Cancellation belongs to the translation, not the lifetime of its producing turn.
export function beginTranslation($, sessionId, direction, signal) {
  const stop = new AbortController();
  const task = { sessionId, direction, stop, shown: false };
  const abort = () => {
    stop.abort();
    redraw($);
  };
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) stop.abort();
  let timer;
  try {
    timer = $.clock.after(250, () => task.show());
  } catch {
    /* Shown when the model is asked. */
  }
  const hide = () => {
    timer?.cancel();
    const tasks = active.get(sessionId);
    if (task.shown && tasks?.delete(task)) {
      if (!tasks.size) active.delete(sessionId);
      redraw($);
    }
    task.shown = false;
  };
  return Object.assign(task, {
    show: () => {
      if (task.shown || stop.signal.aborted) return;
      task.shown = true;
      active.set(sessionId, (active.get(sessionId) || new Set()).add(task));
      redraw($);
    },
    commit: hide,
    finish: () => {
      signal?.removeEventListener("abort", abort);
      hide();
    },
  });
}
export async function isLive($, task) {
  if (task.direction === "input" && (await $.session.id()) !== task.sessionId) task.stop.abort();
  return !task.stop.signal.aborted;
}
function hasActive(sessionId) {
  return [...(active.get(sessionId) || [])].some((task) => !task.stop.signal.aborted);
}
async function cancelTranslations($, sessionId) {
  if ((await $.session.id()) !== sessionId) return;
  for (const task of active.get(sessionId) || []) task.stop.abort();
  redraw($);
}

export async function showRecord($, data, task) {
  if ((await $.session.id()) !== task.sessionId || !(await isLive($, task))) return;
  const output = data.direction === "output";
  const text = [
    `[${noticeTitle(data.inputDisplay ? "input" : data.direction, data)}]`,
    data.inputDisplay ? "Original task:" : output ? "Original answer:" : "Original prompt:",
    data.original,
    data.error ? "Translation error:" : output ? "Chinese translation (not sent to model):" : "English translation:",
    data.error || data.translated,
    ...(data.submitted && data.submitted !== data.translated ? ["Actual submitted prompt:", data.submitted] : []),
    `Local translation trace: ${data.traceFile || "(in memory)"} · ${data.requestId}`,
  ].join("\n\n");
  const kept = await $.session.append({ message: { type: "system", content: [{ type: "text", text }] } });
  if (kept.deny) throw new Error("Translation notice was refused");
}
function show($, sessionId, config, locked) {
  visible = config;
  visibleLocked = locked === true;
  visibleSessionId = sessionId;
  redraw($); // Both the open Pane and the unchanged three-button band.
}
export async function refreshFor($, sessionId) {
  if ((await $.session.id()) !== sessionId) return;
  cancelOtherSessions(sessionId);
  const result = await worker($, { operation: "config", sessionId, modes: await modesFor($, sessionId) });
  if (result.status !== "config") throw new Error("Translation configuration unavailable");
  if ((await $.session.id()) !== sessionId) return;
  show($, sessionId, result.config, result.inputLocked);
  return result.config;
}
async function control($, command, arg, expectedSessionId) {
  const sessionId = expectedSessionId ?? (await $.session.id());
  return inSessionQueue(sessionId, async () => {
    const changed = { text: "Translation session changed; check status in the active session." };
    if ((await $.session.id()) !== sessionId) return changed;
    const modes = { ...(await modesFor($, sessionId)) };
    const result = await worker($, { operation: "config", sessionId, modes });
    if (result.status !== "config") throw new Error("Translation configuration unavailable");
    if ((await $.session.id()) !== sessionId) return changed;
    const field = FIELDS[command];
    let key,
      config = result.config;
    try {
      if (field && arg !== "status") {
        const value = modeValue(arg, result.config[field]);
        if (field === "enabled" && value && result.inputLocked) throw new Error(LOCKED);
        modes[(key = field)] = value;
      } else if (command === "model" && arg !== undefined) {
        modes[(key = "translatorModel")] =
          arg !== NEXT
            ? arg
            : following(result.config.claudeBackend === "pi" ? ["follow"] : MODEL_CYCLE, modelSetting(result.config));
      } else if (command === "thinking" && arg !== undefined) {
        modes[(key = "thinkingLevel")] = arg !== NEXT ? arg : following(THINKING_LEVELS, result.config.thinkingLevel);
      }
      if (key) config = applySettings(result.config, { [key]: modes[key] }, { strict: true });
    } catch (error) {
      return { text: error.message };
    }
    if (key) {
      if (result.persistent) await $.store.set(`modes:${sessionId}`, modes);
      else {
        await writeMemory($, member(sessionId), modes);
        memoryModes.set(sessionId, modes);
      }
    }
    paneMessages.delete(sessionId);
    if ((await $.session.id()) !== sessionId) return changed;
    show($, sessionId, config, result.inputLocked);
    return { text: summary(config, visibleLocked) };
  });
}
async function paneControl($, sessionId, command, arg) {
  try {
    const result = await control($, command, arg, sessionId);
    if ((await $.session.id()) === sessionId && !result.text.startsWith(`${TOOL}:`))
      paneMessages.set(sessionId, result.text);
  } catch {
    paneMessages.set(sessionId, "Settings could not be updated. Reopen /translator to check the current values.");
  }
  redraw($);
}
export async function command($, args) {
  let parsed;
  try {
    parsed = parseCommand(args);
  } catch (error) {
    return { text: error.message };
  }
  if (parsed.command === "help") return { text: HELP };
  if (parsed.command !== "menu") return control($, parsed.command, parsed.arg);
  const sessionId = await $.session.id();
  const config = await inSessionQueue(sessionId, () => refreshFor($, sessionId));
  if (!config || (await $.session.id()) !== sessionId) return { text: "Session changed; reopen /translator." };
  const opened = await $.ui.open({
    id: SETTINGS_PANE,
    title: `${TOOL} settings`,
    focus: true,
    closeOnEscape: true,
    rows: 18,
    columns: 76,
  });
  return {
    text: opened.isPlaced
      ? `${TOOL} settings opened. Changes apply to this session only.`
      : `Settings pane unavailable (${opened.reason}). Use /translator help for direct controls.`,
  };
}

export async function renderPane($, e) {
  const { Box, Text, Input, Button } = $.ui.resolve(e);
  const sessionId = await $.session.id();
  if (visibleSessionId !== sessionId)
    return Text({ dimColor: true, children: "Session changed. Reopen /translator to load its settings." });
  const config = visible;
  const pi = config.claudeBackend === "pi";
  const model = modelSetting(config);
  const set = (name, value) => paneControl($, sessionId, name, value);
  const heading = (text, aside) =>
    Box({
      flexDirection: "row",
      columnGap: 1,
      marginTop: 1,
      children: [
        Text({ bold: true, dimColor: true, children: text }),
        ...(aside ? [Text({ dimColor: true, children: `· ${aside}` })] : []),
      ],
    });
  const row = (button, value, hint, valueWidth = 10) =>
    Box({
      flexDirection: "row",
      children: [
        Box({ width: 17, flexShrink: 0, children: Button({ ...button, plain: true }) }),
        Box({
          key: `${button.key}-value`,
          ...(valueWidth ? { width: valueWidth } : { marginRight: 2 }),
          flexShrink: 0,
          children: value,
        }),
        Text({ dimColor: true, wrap: "truncate-end", children: hint }),
      ],
    });
  const state = (field) => {
    const value = featureState(config, field, visibleLocked);
    return Text({
      bold: value === "ON",
      color: value === "ON" ? "success" : value === "LOCKED" ? "warning" : "inactive",
      children: value,
    });
  };
  const modelHint =
    model !== "follow"
      ? "pinned for translations only"
      : pi
        ? "Pi’s default, not the Claude session model"
        : "follows the session, including /model";
  return Box({
    flexDirection: "column",
    paddingX: 1,
    children: [
      Box({
        flexDirection: "row",
        justifyContent: "space-between",
        children: [
          Text({ bold: true, children: TOOL }),
          Text({ dimColor: true, children: "this session · applies at once" }),
        ],
      }),
      heading("SWITCHES"),
      ...FEATURES.map(({ id, field, label, hint }, index) =>
        row(
          { key: `settings-${id}`, hotkey: String(index + 1), label, onPress: () => set(id, "toggle") },
          state(field),
          id === "input" && visibleLocked ? LOCKED : hint,
        ),
      ),
      heading("TRANSLATION MODEL", pi ? "Pi backend" : "Claude native"),
      row(
        { key: "settings-model", hotkey: "m", label: "Model", onPress: () => set("model", NEXT) },
        Text({ bold: true, children: model }),
        modelHint,
        0,
      ),
      row(
        { key: "settings-thinking", hotkey: "t", label: "Thinking", onPress: () => set("thinking", NEXT) },
        Text({ bold: true, children: config.thinkingLevel }),
        THINKING_LEVELS.join(" · "),
        0,
      ),
      Box({
        flexDirection: "row",
        children: [
          Box({
            width: 17,
            flexShrink: 0,
            children: Button({
              key: "settings-model-edit",
              hotkey: "i",
              label: "Model ID",
              plain: true,
              onPress: () => {
                $.ui.focus({ requestId: SETTINGS_PANE, key: "settings-model-id" }).catch(() => {});
              },
            }),
          }),
          Box({
            flexGrow: 1,
            children: Input({
              key: "settings-model-id",
              value: model === "follow" ? "" : model,
              placeholder: pi ? "provider/model, then Enter" : "sonnet or a full model ID, then Enter",
              submitLabel: "Apply",
              onSubmit: (value) => set("model", value.trim()),
            }),
          }),
        ],
      }),
      ...(hasActive(sessionId)
        ? [
            Box({
              marginTop: 1,
              children: row(
                {
                  key: "settings-cancel",
                  hotkey: "4",
                  label: "Cancel",
                  onPress: () => cancelTranslations($, sessionId),
                },
                Text({ color: "warning", children: "running" }),
                "stops the pending translation",
              ),
            }),
          ]
        : []),
      ...(paneMessages.has(sessionId)
        ? [
            Box({
              key: "settings-message",
              marginTop: 1,
              children: Text({ color: "warning", children: paneMessages.get(sessionId) }),
            }),
          ]
        : []),
      Box({
        flexDirection: "row",
        justifyContent: "space-between",
        marginTop: 1,
        children: [
          Text({
            dimColor: true,
            wrap: "truncate-end",
            children: "1–3 toggle · m model · t thinking · i model ID · esc close",
          }),
          Button({
            key: "settings-close",
            label: "Done",
            plain: true,
            role: "dismiss",
            onPress: () => $.ui.close({ id: SETTINGS_PANE }),
          }),
        ],
      }),
    ],
  });
}

export function isVisible(sessionId) {
  return visibleSessionId === sessionId;
}
export async function renderHint($, e, next, sessionId) {
  if (e.surface === "terminal") {
    const isDraft = e.props.isDraft === true;
    if (isDraft && !drafts.get(sessionId)) void restoreOriginal($, sessionId).catch(() => {});
    drafts.set(sessionId, isDraft);
  }
  const tasks = [...(active.get(sessionId) || [])];
  const translating = tasks.find((task) => task.direction === "input")?.direction ?? tasks[0]?.direction;
  const status = compactStatus(visible, { inputLocked: visibleLocked, translating });
  return next({ ...e, props: { ...e.props, tail: `${e.props.tail ?? ""}  ${status}` } });
}

// No hotkeys here: digits in an empty editor belong to the prompt.
export async function renderBand($, e, next) {
  if (e.props.hasSurvey) return next(e);
  const { Box, Button } = $.ui.resolve(e);
  const sessionId = await $.session.id();
  const modes = visibleSessionId === sessionId ? visible : DEFAULTS;
  return Box({
    flexDirection: "column",
    children: [
      await next(e),
      Box({
        flexDirection: "row",
        columnGap: 1,
        children: [
          ...FEATURES.map(({ id, field, label }) =>
            Button({
              key: `translation-${id}`,
              label: `${label}: ${featureState(modes, field, visibleSessionId === sessionId && visibleLocked)}`,
              onPress: () => control($, id, "toggle", sessionId),
            }),
          ),
          ...(hasActive(sessionId)
            ? [
                Button({
                  key: "translation-cancel",
                  label: "Cancel translation",
                  onPress: () => cancelTranslations($, sessionId),
                }),
              ]
            : []),
        ],
      }),
    ],
  });
}
