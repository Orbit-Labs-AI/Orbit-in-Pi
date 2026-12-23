import assert from "node:assert/strict";
import { freshHooks } from "./claude-module.mjs";
import { setImmediate } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { applySettings, DEFAULTS } from "../../claude-code/hooks/settings.js";

const TRANSLATED = "这个版本可以安全部署。\n完成。";
// What the transcript draws. The mod also keeps per-session bookkeeping in $.state.
const DISPLAY = ["answers", "prompts"];
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};

// `surfaces`: what draws the session; with one, an answer is translated after its turn.
async function harness({ noPersist = false, native = false, backend = 'native', locked = false, surfaces, unsupported = [] } = {}) {
  const { register } = await freshHooks();
  let hooks = [];
  const h = { sessionId: "session-a", calls: [], completions: [], entered: [], rows: [], registered: [], opened: [], toasts: [], invalidations: 0, spawnClosed: 0,
    store: new Map(), storeReads: [], storeWrites: [], states: new Map(), notices: [], statuses: [] };
  const on = (event, match, run) => {
    if (unsupported.includes(event)) throw new Error(`Unsupported event: ${event}`);
    if (typeof match === "function") { run = match; match = {}; }
    const hook = { event, match, run };
    hooks.push(hook);
    return { catch: (handle) => { hook.handle = handle; } };
  };
  const matches = (match, input) => Object.entries(match).every(([key, value]) => Array.isArray(value) ? value.includes(input?.[key])
    : value && typeof value === "object" ? matches(value, input?.[key]) : input?.[key] === value);
  const handler = (event, input) => hooks.find((hook) => hook.event === event && matches(hook.match, input)).run;
  const stateKey = (ref) => JSON.stringify([h.sessionId, ref.plugin, ref.key, ref.id]);
  const $ = {
    env: { get: async (name) => name === "TRANSLATOR_NO_PERSIST" ? (noPersist ? "1" : "0") : "/fixture-home" },
    session: {
      id: async () => h.sessionId,
      model: async () => "offline-model",
      ...(surfaces && { surfaces: async () => surfaces }),
      append: async ({ message }) => { await h.beforeNotice?.(); h.notices.push(message); return { uuid: `notice-${h.notices.length}`, message }; },
    },
    store: {
      get: async (key) => { h.storeReads.push(key); return structuredClone(h.store.get(key)); },
      set: async (key, value) => { h.storeWrites.push(key); await h.beforeStore?.(key, value); h.store.set(key, structuredClone(value)); },
    },
    state: {
      get: async (ref) => ({ value: h.states.get(stateKey(ref)), version: 0 }),
      set: async (ref, value) => {
        if (DISPLAY.includes(ref.key)) await h.beforeState?.();
        if (ref.key === 'memory') await h.beforeStore?.(ref, value);
        h.states.set(stateKey(ref), value);
        return { isSet: true, version: 1 };
      },
    },
    agent: { list: async () => h.agents ?? [] },
    command: { register: async (spec) => { h.registered.push(spec); }, list: async () => { if (!h.commands) throw new Error('no list'); return h.commands; } },
    clock: { after: (ms, run) => { const timer = setTimeout(run, ms); if (ms > 0) timer.unref(); return { cancel: () => clearTimeout(timer) }; },
      now: async () => Date.now(), sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) },
    model: { complete: async (request, options) => { h.completions.push({ request, signal: options.signal }); return await h.completeModel?.(request, options) || { isAnswered: false, reason: 'api-error' }; } },
    ui: {
      status: async (text) => { h.statuses.push({ sessionId: h.sessionId, text }); },
      invalidate: () => { h.invalidations++; }, toast: async (text) => { h.toasts.push(text); },
      open: async (pane) => { h.opened.push(pane); return { isPlaced: true }; }, close: async () => {},
      resolve: () => Object.fromEntries(["Box", "Text", "Markdown", "Button", "Select", "Input"].map((type) => [type, (props) => ({ type, props })])),
    },
    process: { run: async (_argv, { stdin }) => {
      const req = JSON.parse(stdin);
      h.calls.push(req);
      await h.beforeWorker?.(req);
      const config = applySettings({ ...DEFAULTS, claudeBackend: backend }, req.modes);
      if (locked) config.enabled = false;
      const result = h.workerResult?.(req, config) || (req.operation === "config" ? { status: "config", persistent: !noPersist, inputLocked: locked, config }
        : native && ['input', 'output'].includes(req.operation) ? { status: 'prepared', request: { model: config.claudeModel || req.model, effort: config.thinkingLevel }, continuation: req }
        : req.operation === 'finish' ? { status: 'translated', text: 'Please check.', data: { ...req.continuation, translated: TRANSLATED, direction: req.continuation.operation, requestId: 'fixture-trace' } }
        : req.operation === "output" && config.outputEnabled ? { status: "translated", data: {
          direction: "output", sessionId: req.sessionId, original: req.text, translated: TRANSLATED, requestId: "fixture-trace",
        } } : { status: "skipped", text: req.text });
      return { stdout: JSON.stringify(result), exitCode: 0 };
    } },
  };
  $.process.spawn = (request) => {
    let yielded = false, ended = false, processResult;
    const result = deferred();
    return {
      result: result.promise,
      next: async () => {
        if (!yielded && !ended) {
          yielded = true;
          processResult = await $.process.run(request.argv, { stdin: request.input });
          return { done: false, value: { stream: 'stdout', text: processResult.stdout } };
        }
        ended = true;
        result.resolve();
        return { done: true, value: { code: processResult?.exitCode || 0, signal: null } };
      },
      return: async () => { ended = true; h.spawnClosed++; result.resolve(); return { done: true, value: { code: null, signal: 'SIGTERM' } }; },
    };
  };
  register(on, { bridgePath: "/fixture-bridge.mjs" });
  h.$ = $;
  h.handler = handler;
  h.recover = (event, e, next) => hooks.find((hook) => hook.event === event && matches(hook.match, e)).handle($, e, next);
  h.drawn = () => [...h.states.keys()].filter((key) => DISPLAY.includes(JSON.parse(key)[2])).length;
  // Claude Code reloads the module when its files change: a fresh copy with empty
  // variables takes every later event, sharing the host and its $.state, while
  // the old copy finishes what it was running.
  h.reload = async () => {
    hooks = [];
    const { register: fresh } = await freshHooks();
    fresh(on, { bridgePath: "/fixture-bridge.mjs" });
    await h.start();
  };
  h.turnStart = (turnId) => handler('turn.start', {})($, { turnId, text: '' }, async () => ({ turnId }));
  // Typed while a turn runs: next() returns once the prompt is queued, before any row is stored.
  h.queue = async (text = '请检查') => {
    const submit = hooks.find((hook) => hook.event === 'prompt.submit');
    const next = Object.assign(async (e) => { next.called = true; h.entered.push(e); return h.dropNext ? { drop: 'Dropped below' } : { text: e.text }; }, { called: false });
    return submit.run($, { text, origin: { kind: 'composer' }, turnId: 'running-turn' }, next);
  };
  // The engine stores a row: the prompt as its own turn, or folded into a running turn.
  // `h.rows` holds each row as stored: what the model reads.
  h.append = (event) => handler('session.append', event)($, event, async (row) => { h.rows.push(row); return { uuid: event.uuid, message: row.message }; });
  h.read = () => h.rows.at(-1).message.content.map((block) => block.text).join('\n');
  h.storedPrompt = (uuid, text) => h.append({ door: 'prompt', uuid, origin: { kind: 'composer' },
    message: { type: 'user', role: 'user', content: [{ type: 'text', text }] } });
  h.folded = (uuid, text) => h.append({ door: 'delivery', uuid, origin: { kind: 'composer' },
    message: { type: 'attachment', name: 'queued_command', role: 'user', content: [{ type: 'text',
      text: `<system-reminder>\nThe user sent a new message while you were working:\n${text}\n\nThis is how Claude Code surfaces messages the user sends mid-turn.\n</system-reminder>` }] } });
  h.command = (subcommand = '', arg = '') => handler('command.run', { command: 'translator' })($, { command: 'translator', args: `${subcommand} ${arg}`.trim() });
  h.start = () => handler('session.start', {})($, {}, async () => ({}));
  h.resume = () => handler('classic.SessionStart', { source: 'resume' })($, { source: 'resume', session_id: h.sessionId,
    transcript_path: `/fixture/projects/-work/${h.sessionId}.jsonl` }, async () => ({}));
  h.hasHook = (event) => hooks.some((hook) => hook.event === event);
  h.classic = (e) => handler('classic.SessionStart', { source: e.source })($, e, async () => ({}));
  // Any prompt event: by default the person's, typed while Claude is idle, never stored.
  h.submit = (e) => {
    const submit = hooks.find((hook) => hook.event === 'prompt.submit');
    const next = Object.assign(async (input) => { next.called = true; h.entered.push(input); return { text: input.text }; }, { called: false });
    return submit.run($, { origin: { kind: 'composer' }, ...e }, next);
  };
  h.prompt = async (signal) => {
    const hook = hooks.find((hook) => hook.event === 'prompt.submit');
    const next = Object.assign(async (e) => { next.called = true; h.entered.push(e); return { text: e.text }; }, { signal, called: false });
    const e = { text: '请检查', origin: { kind: 'composer' } };
    try { return await hook.run($, e, next); } catch { return hook.handle($, e, next); }
  };
  h.band = () => handler("ui.render", { component: "AbovePrompt" })($, { component: "AbovePrompt", props: {} }, async () => ({}));
  h.pane = () => handler('ui.render', { component: 'Pane', requestId: 'translation-settings' })($, { component: 'Pane', requestId: 'translation-settings', props: {} });
  h.renderPrompt = (uuid, text, origin = { kind: 'composer' }, surface = 'terminal') => handler('ui.render', { component: 'UserMessage' })($, {
    component: 'UserMessage', surface, requestId: uuid, props: { text, origin, isExpanded: false },
  }, async () => ({ type: 'original', props: { text } }));
  // The engine stores the submitted prompt as a row while the dispatch runs; `below`
  // is what hooks below this one make of its text.
  h.submitStored = async (uuid, text = '请检查', below = (entered) => entered) => {
    const submit = hooks.find((hook) => hook.event === 'prompt.submit');
    const append = handler('session.append', { door: 'prompt' });
    const next = Object.assign(async (e) => {
      next.called = true;
      h.entered.push(e);
      const message = { type: 'user', role: 'user', content: [{ type: 'text', text: below(e.text) }] };
      await append($, { door: 'prompt', uuid, message, origin: { kind: 'composer' } }, async (row) => { h.rows.push(row); return { uuid, message: row.message }; });
      return { text: e.text };
    }, { called: false });
    return submit.run($, { text, origin: { kind: 'composer' } }, next);
  };
  h.hint = async () => (await handler('ui.render', { component: 'PromptHint' })($, { component: 'PromptHint', surface: 'terminal', props: { hint: '? for shortcuts', isDraft: false, isWorking: false } }, async (e) => e)).props.tail;
  h.render = (uuid, text, props = {}) => handler("ui.render", { component: "AssistantMessage" })($, {
    component: "AssistantMessage", surface: "terminal", requestId: uuid, props: { text, isFirstOfReply: true, ...props },
  }, async () => ({ type: "original", props: { text } }));
  h.step = async (turnId, rows, signal, { beforeRows, stopReason = "end_turn", index = 0, agentId, toolUses = [] } = {}) => {
    const answer = rows.map((row) => row.text).join("\n");
    const e = { turnId, index, agentId };
    // The host passes turn.step its next step as an async generator; this stub only awaits and returns.
    // oxlint-disable-next-line require-yield
    const stream = handler("turn.step", e)($, e, Object.assign(async function* () {
      await beforeRows?.();
      for (const { uuid, text } of rows) {
        const event = { uuid, door: "response", agentId, message: { type: "assistant", content: [{ type: "text", text }] } };
        const stored = await handler("session.append", event)($, event, async () => ({ uuid, message: event.message }));
        assert.deepEqual(stored, { uuid, message: event.message }, "The original response is never rewritten");
      }
      return { answer, stopReason, toolUses };
    }, { signal }));
    let step = await stream.next();
    while (!step.done) step = await stream.next();
    assert.equal(step.value.answer, answer);
    return answer;
  };
  h.complete = (turnId, answer, extra = {}) => {
    const e = { turnId, answer, reason: "answer", isAborted: false, ...extra };
    return handler("turn.complete", e)($, e, async () => ({ text: answer }));
  };
  return h;
}

const markdown = (tree) => tree.type === "Markdown" ? [tree.props.text]
  : [tree.props?.children || []].flat().flatMap((child) => child && typeof child === "object" ? markdown(child) : []);

const elements = (tree) => [tree, ...[tree.props?.children || []].flat().flatMap((child) => typeof child === 'object' ? elements(child) : [])];
const element = (tree, key) => elements(tree).find((node) => node.props?.key === key)?.props;

const settle = async () => { for (let i = 0; i < 40; i++) await setImmediate(); };

const outputCalls = (h) => h.calls.filter((c) => c.operation === 'output').length;

const handler = (h, event, match = {}) => h.handler(event, match);
const $ = (h) => h.$;
const translations = { '请检查': 'Please check.', '请检查日志': 'Please check the logs.', '/tmp/日志.txt 里有错误': 'There is an error in /tmp/日志.txt' };
const translateAll = (req) => req.operation === 'input' ? { status: 'translated', text: translations[req.text] ?? 'Translated.',
  data: { direction: 'input', sessionId: req.sessionId, original: req.text, translated: translations[req.text] ?? 'Translated.', requestId: randomUUID() } } : undefined;

export { TRANSLATED, deferred, harness, markdown, elements, element, settle, outputCalls, handler, $, translateAll };
