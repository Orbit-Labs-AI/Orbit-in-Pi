export const observation = (overrides = {}) => ({
  version: 1,
  source: "fixture",
  agentId: "worker-1",
  requestId: "request-1",
  sequence: 2,
  sessionId: "synthetic-session",
  anchorId: "anchor",
  toolCallId: "call-1",
  provider: "fixture",
  model: "model",
  state: "complete",
  timingBasis: "external_request_start",
  elapsedMs: 30000,
  ttftMs: 20000,
  responseMs: 25000,
  outputTokens: 200,
  reasoningTokens: 150,
  stopReason: "stop",
  ...overrides,
});

/** The part of a child's SessionManager the metrics bridges read: a branch that ends with this reply. */
export const sessionEndingWith = (message, extra = {}) => ({
  getLeafId: () => "reply",
  getEntry: (id) => (id === "reply" ? { type: "message", id, parentId: null, message } : undefined),
  ...extra,
});

// Shape of Pi 1.3 examples/extensions/subagent, including fields that must never be copied.
export const subagentDetails = (mode = "single") => ({
  mode,
  agentScope: "user",
  projectAgentsDir: "/private-fixture",
  results: [
    {
      agent: "worker",
      model: "fixture/model",
      exitCode: 0,
      step: 1,
      task: "PRIVATE TASK FIXTURE",
      messages: [{ role: "assistant", content: [{ type: "text", text: "PRIVATE RESULT FIXTURE" }] }],
      stderr: "PRIVATE STDERR FIXTURE",
      usage: { input: 30, output: 200, cacheRead: 10, cacheWrite: 4, cost: 0.2, turns: 2, contextTokens: 1000 },
    },
  ],
});
