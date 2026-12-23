import { AgentSession, SessionManager } from "@earendil-works/pi-coding-agent";
import { recordingPi } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { DashboardFeed } from "../../src/engine/dashboard-feed.ts";
import { MetricsEngine } from "../../src/engine/engine.ts";
import { applyDashboardDelta } from "../../src/protocol/delta.ts";
import { modelRegistry, SONNET, tokens } from "./pricing.mjs";

export const MODEL = {
  provider: "anthropic",
  id: "claude-sonnet-4-5",
  name: "Claude Sonnet 4.5",
  api: "anthropic-messages",
  contextWindow: 200_000,
  maxTokens: 16_384,
  cost: SONNET,
  promptCache: { short: 300, long: 3600 },
};

export const text = (value) => [{ type: "text", text: value }];
const overTheWire = (value) => JSON.parse(JSON.stringify(value));

/** The engine in a session of Pi's own session manager, without the rest of the extension. */
export function openEngine(
  t,
  {
    sessionManager: sm = SessionManager.inMemory("/tmp/project", { id: "session" }),
    model = MODEL,
    models = [model],
    registry,
    settings = {},
    tools = [],
    active = tools,
    commands = [],
    context = {},
  } = {},
) {
  const { pi } = recordingPi({
    getAllTools: () => tools,
    getActiveTools: () => active.map(({ name }) => name),
    getCommands: () => commands,
    getSettings: () => settings,
    getThinkingLevel: () => "high",
  });
  const ctx = {
    mode: "tui",
    hasUI: true,
    cwd: "/tmp/project",
    model,
    thinkingLevel: "high",
    sessionManager: sm,
    modelRegistry: modelRegistry(models, registry),
    getSystemPrompt: () => "The whole prompt.",
    getContextUsage: () =>
      AgentSession.prototype.getContextUsage.call({ sessionManager: sm, _limitsModel: () => ctx.model }),
    ...context,
  };
  const engine = new MetricsEngine(pi, "/nonexistent");
  engine.restore(ctx);
  const feed = new DashboardFeed(engine);
  let time = 0;
  const store = (message) => sm.appendMessage({ timestamp: ++time, ...message });
  return {
    engine,
    feed,
    sm,
    ctx,
    get view() {
      return feed.getSnapshot();
    },
    user: (content) => store({ role: "user", content }),
    /** A reply with this content, or this text, and these tokens. */
    reply: (content, usage = {}, fields = {}) =>
      store({
        role: "assistant",
        provider: model.provider,
        model: model.id,
        api: model.api,
        stopReason: "stop",
        content: typeof content === "string" ? text(content) : content,
        usage: tokens(usage),
        ...fields,
      }),
    result: (toolCallId, toolName, fields = {}) =>
      store({ role: "toolResult", toolCallId, toolName, content: [], isError: false, ...fields }),
    /** Pi is about to send these messages. */
    request: (messages) => engine.requestStarted(structuredClone(messages), ctx),
    /** A dashboard in another process, which gets the snapshot and then only what changes, as JSON. */
    dashboard() {
      const deltas = [];
      let shown = overTheWire(feed.getSnapshot());
      const stop = feed.subscribe((delta) => {
        deltas.push(delta);
        shown = applyDashboardDelta(shown, overTheWire(delta));
      });
      t.after(stop);
      /** What the engine has, and what the dashboard made of the changes it was sent. */
      const both = () => {
        const now = overTheWire(feed.getSnapshot());
        for (const { session } of [now, shown]) session.updatedAtMs = 0;
        return [shown, now];
      };
      return { deltas, both };
    },
  };
}
