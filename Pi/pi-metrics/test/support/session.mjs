import assert from "node:assert/strict";
import { stripVTControlCharacters } from "node:util";
import { AgentSession, SessionManager } from "@earendil-works/pi-coding-agent";
import { recordingContext, recordingPi } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import metricsExtension from "../../index.ts";
import { modelRegistry } from "./pricing.mjs";

export const usage = {
  input: 120,
  output: 40,
  cacheRead: 80,
  cacheWrite: 5,
  totalTokens: 245,
  cost: { input: 0.001, output: 0.002, cacheRead: 0.001, cacheWrite: 0.001, total: 0.005 },
};

export const reply = (overrides = {}) => ({
  role: "assistant",
  content: [],
  provider: "fixture",
  model: "model",
  api: "openai-completions",
  usage: structuredClone(usage),
  stopReason: "stop",
  timestamp: 1,
  ...overrides,
});

const emptyUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 };

export const plain = (lines) => stripVTControlCharacters([lines].flat().join("\n"));

const ANSI = { error: 31, warning: 33 };
const theme = {
  bg: (_color, text) => text,
  fg: (color, text) => `\x1b[${ANSI[color] ?? 36}m${text}\x1b[0m`,
  bold: (text) => `\x1b[1m${text}\x1b[22m`,
  getThinkingBorderColor: () => (text) => theme.fg("border", text),
};

/** One clock for every session of a test: `now` moves only when the test says so, and timers run with it. */
class Clock {
  static #of = new WeakMap();
  now = 0;
  timers = new Set();

  static for(t) {
    const known = Clock.#of.get(t);
    if (known) return known;
    const clock = new Clock();
    Clock.#of.set(t, clock);
    t.mock.method(performance, "now", () => clock.now);
    t.mock.method(globalThis, "setInterval", (run) => {
      const timer = { run, unref: () => timer };
      clock.timers.add(timer);
      return timer;
    });
    t.mock.method(globalThis, "clearInterval", (timer) => void clock.timers.delete(timer));
    return clock;
  }

  tick(now) {
    this.now = now;
    for (const { run } of this.timers) run();
  }
}

/** The terminal a session draws in: its footer and working indicator, and what other extensions put there. */
class Screen {
  footer;
  renders = 0;
  branchListeners = new Set();
  /** What an extension shows over Pi. */
  overlay;
  terminal = { columns: 110, rows: 40 };
  #working = {};

  constructor(ui, { tuiMode = "fullscreen", statuses = new Map() }) {
    this.ui = ui;
    this.statuses = statuses;
    Object.assign(ui, {
      theme: { ...theme },
      custom: (factory) =>
        new Promise((resolve) => {
          const done = () => {
            this.overlay?.dispose?.();
            this.overlay = undefined;
            resolve(undefined);
          };
          this.overlay = factory(
            { terminal: this.terminal, requestRender: () => void this.renders++ },
            theme,
            { matches: () => false },
            done,
          );
        }),
      setWorkingIndicator: (indicator) => void (this.#working.indicator = indicator),
      setWorkingMessage: (message) => void (this.#working.message = message),
      setFooter: (factory) => {
        this.footer?.dispose?.();
        this.footer = factory?.(
          { mode: tuiMode, terminal: this.terminal, requestRender: () => void this.renders++ },
          theme,
          {
            onBranchChange: (listener) => {
              this.branchListeners.add(listener);
              return () => this.branchListeners.delete(listener);
            },
            getGitBranch: () => "feature/test",
            getExtensionStatuses: () => this.statuses,
          },
        );
      },
    });
  }

  /** The footer's rows as text. */
  view(width = 180) {
    return plain(this.footer.render(width));
  }

  /** The text of the working indicator; undefined while it is Pi's own. */
  get working() {
    const { indicator, message } = this.#working;
    assert.equal(indicator === undefined, message === undefined);
    return message && plain(message);
  }
}

/**
 * Pi Metrics in a session of Pi's own session manager. The test sends the events Pi would, streams replies on a clock
 * it moves, and reads the footer, the notices and the entries that were saved.
 */
export async function metricsSession(t, options = {}) {
  const clock = Clock.for(t);
  const sm =
    options.sessionManager ?? SessionManager.inMemory("/tmp/工作 space", { id: options.sessionId ?? "test-session" });
  let failSaving = () => false;
  const bus = new Map();
  const host = recordingPi({
    events: {
      on: (channel, listener) => {
        bus.set(channel, listener);
        return () => bus.delete(channel);
      },
      emit: (channel, data) => bus.get(channel)?.(data),
    },
    getFlag: (name) => options.flags?.[name] ?? false,
    appendEntry: (type, data) => {
      if (failSaving(type)) throw new Error("synthetic storage failure");
      sm.appendCustomEntry(type, data);
    },
    ...options.pi,
  });
  const mode = options.mode ?? "tui";
  const { ctx, record, expire } = recordingContext(sm.getCwd(), {
    mode,
    hasUI: mode === "tui" || mode === "rpc",
    signal: options.signal,
    model: { provider: "fixture", id: "model", contextWindow: 1000 },
    thinkingLevel: "high",
    sessionManager: sm,
    getContextUsage: () =>
      AgentSession.prototype.getContextUsage.call({ sessionManager: sm, _limitsModel: () => ctx.model }),
    ...options.context,
  });
  ctx.modelRegistry = modelRegistry(options.models);
  const screen = new Screen(ctx.ui, options);
  const timers = clock.timers.size;
  metricsExtension(host.pi);
  assert.equal(clock.timers.size, timers, "loading the extension starts no timer");

  let started = false;
  const emit = async (name, data = {}) => {
    if (name === "session_start" || name === "session_shutdown") started = name === "session_start";
    const answer = await host.emit(name, { type: name, ...data }, ctx);
    assert.equal(answer, undefined, `${name}: Pi Metrics only observes`);
  };
  const saved = (type) => sm.getEntries().flatMap((entry) => (entry.customType === type ? [entry.data] : []));
  const session = {
    ...host,
    sm,
    ctx,
    expire,
    clock,
    screen,
    notices: record.notices,
    questions: record.questions,
    emit,
    saved,
    bus,
    get requests() {
      return saved("orbit.pi-metrics.v3");
    },
    failSaving: (when) => void (failSaving = typeof when === "function" ? when : () => when),
    /** Types `/metrics <args>`; returns what the user was told last. */
    async command(args = "") {
      await host.commands.get("metrics").handler(args, ctx);
      return record.notices.at(-1)?.message;
    },
    /** The text `/metrics details` opens. */
    async details() {
      const done = session.command("details");
      const panel = await until(() => screen.overlay, "the details reader");
      const size = screen.terminal.rows;
      screen.terminal.rows = 500;
      const text = plain(panel.render(480)).replace(/ +/g, " ");
      screen.terminal.rows = size;
      panel.handleInput("\x1b");
      await done;
      return text;
    },
    /** A piece of the reply; `counted` is what its provider said of the usage so far. */
    delta: (type, delta, counted) =>
      emit("message_update", {
        message: reply({ usage: { ...emptyUsage, ...counted } }),
        assistantMessageEvent: { type, delta },
      }),
    /** Pi stores the reply, and a turn that called tools ends with the next one's start. */
    async finish(message, { stored = message } = {}) {
      await emit("message_end", { message });
      const id = sm.appendMessage(stored);
      return id;
    },
    /** One request: 700 ms to the first thought, a tool call or text until 1.4 s, then 28.6 s of tools. */
    async respond(message = reply()) {
      const start = clock.now;
      await emit("agent_start");
      sm.appendMessage({ role: "user", content: "a prompt that is not copied", timestamp: 1 });
      await emit("context_with_system", { messages: [{ role: "user", content: "a prompt that is not copied" }] });
      clock.tick(start + 700);
      await session.delta("thinking_delta", "a");
      clock.tick(start + 1000);
      await session.delta("toolcall_delta", "[1, 2]");
      clock.tick(start + 1400);
      const id = await session.finish(message);
      clock.tick(start + 30_000);
      if (message.stopReason === "toolUse") await emit("turn_start");
      else {
        await emit("agent_end");
        await emit("agent_settled", { aborted: message.stopReason === "aborted" });
      }
      return { id, record: session.requests.at(-1) };
    },
  };
  t.after(async () => {
    failSaving = () => false;
    if (started) await emit("session_shutdown");
    screen.footer?.dispose?.();
  });
  return session;
}
