import { dashboardScreen } from "./dashboard-screen.ts";

function makeMockProvider(snap) {
  return {
    page(list, start, limit) {
      const all = {
        turns: snap.turns,
        points: snap.trajectory.points,
        events: snap.trajectory.events,
        codemode: snap.codemode.executions,
      }[list];
      return { list, start, total: all.length, items: all.slice(start, start + limit) };
    },
    inspectTurn(entryId) {
      if (entryId !== "e-2") return null;
      return {
        entryId: "e-2",
        turnIndex: 2,
        role: "assistant",
        timestampMs: 1_769_999_910_000,
        model: "anthropic/claude-opus-5-5",
        stopReason: "toolUse",
        costUsd: 0.128,
        ttftMs: 1180,
        streamMs: 36800,
        effTps: 84.2,
        tokens: { input: 6200, output: 3100, reasoning: 1400, cacheRead: 58000, cacheWrite: 6200 },
        sections: [
          {
            kind: "harness",
            title: "rex-reminder",
            badge: "custom",
            tokens: 120,
            rawChars: 480,
            content: "Exact harness-injected context body\x1b]2;strip\x07 line 2",
            collapsedByDefault: false,
          },
          {
            kind: "thinking",
            title: "Thinking",
            badge: "reasoning",
            tokens: 1400,
            rawChars: 5600,
            content: "Internal reasoning steps for map labels",
            collapsedByDefault: true,
          },
          {
            kind: "assistant",
            title: "Assistant Response",
            badge: null,
            tokens: 1700,
            rawChars: 6800,
            content: "Running codemode to check the garden map workspace.",
            collapsedByDefault: false,
          },
        ],
      };
    },
    inspectContextBlock(blockId) {
      if (blockId !== "sys:rex_terminal") return null;
      return {
        blockId: "sys:rex_terminal",
        categoryKey: "harness",
        title: "rex_terminal section",
        badge: "harness",
        tokens: 2400,
        rawChars: 9600,
        isHarness: true,
        isEphemeral: false,
        cacheStatus: "cached",
        content: "Garden map preview.\nLabel each plant in both languages.",
        sourcePath: "/fixture/AGENTS.md",
      };
    },
    inspectCodemodeSpan(callId, spanId) {
      const ex = snap.codemode.executions.find((e) => e.callId === callId);
      if (!ex) return null;
      const sp = spanId ? (ex.spans.find((s) => s.spanId === spanId) ?? null) : null;
      return {
        callId,
        spanId: sp?.spanId ?? null,
        title: sp?.name ?? callId,
        status: sp?.status ?? ex.status,
        wallMs: ex.wallMs,
        totalWorkMs: ex.totalWorkMs,
        peakConcurrency: ex.peakConcurrency,
        scriptCode: "await Promise.all([tools.read('a.ts'), models.classify('x')])",
        span: sp,
        argsText: sp?.model ?? '{"path":"a.ts"}',
        resultPreview: '{"label":"performance"}',
        error: sp?.error ?? null,
        modelUsageTokens: ex.modelUsageTokens,
        costUsd: sp?.costUsd ?? ex.costUsd,
      };
    },
    inspectAgent(agentKey) {
      const node = snap.agents.nodes.find((n) => n.agentKey === agentKey);
      if (!node) return null;
      return {
        node,
        requests: [
          {
            requestId: "req-1",
            provider: node.provider,
            model: node.model,
            state: "complete",
            stopReason: "stop",
            ttftMs: 920,
            responseMs: 3200,
            effTps: 91.5,
            input: 1800,
            output: 700,
            reasoning: 200,
            cacheRead: 7000,
            cacheWrite: 0,
            costUsd: 0.021,
          },
        ],
      };
    },
  };
}

export function display(snapshot, { ask, look = { theme: "dark", truecolor: true }, refresh, close } = {}) {
  const questions = [];
  const provider = makeMockProvider(snapshot);
  const answer = {
    agent: (q) => provider.inspectAgent(q.agentKey),
    context: (q) => provider.inspectContextBlock(q.blockId),
    turn: (q) => provider.inspectTurn(q.entryId),
    codemode: (q) => provider.inspectCodemodeSpan(q.callId, q.spanId),
    page: (q) => provider.page(q.list, q.start, q.limit),
  };
  const host = {
    ask(question, receive) {
      questions.push(question);
      if (ask) ask(question, receive);
      else receive(answer[question.kind](question));
    },
    close: () => close?.(),
    refresh: () => refresh?.(),
  };
  return { questions, ...dashboardScreen(host, look, snapshot) };
}
