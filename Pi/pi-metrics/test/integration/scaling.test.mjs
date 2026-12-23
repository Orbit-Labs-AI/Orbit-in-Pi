import assert from "node:assert/strict";
import test from "node:test";
import { footerState } from "../../src/footer/footer-state.ts";
import { reportV2, started } from "../support/agents.mjs";
import { openEngine } from "../support/engine.mjs";
import { metricsSession, reply } from "../support/session.mjs";

const READS = ["getEntries", "getBranch", "buildSessionProjection", "getEntry"];

/** How often a turn reads the session, counted over this many turns with a footer that is drawn. */
async function readsPerTurn(t, turns) {
  const s = await metricsSession(t);
  await s.emit("session_start");
  const counts = Object.fromEntries(READS.map((name) => [name, 0]));
  for (const name of READS) {
    const read = s.sm[name].bind(s.sm);
    s.sm[name] = (...args) => {
      counts[name]++;
      return read(...args);
    };
  }
  const messages = [];
  for (let turn = 0; turn < turns; turn++) {
    const user = { role: "user", content: "next", timestamp: turn };
    const answer = reply({ content: [{ type: "text", text: `turn ${turn}` }], timestamp: turn });
    await s.emit("before_agent_start", { systemPrompt: "Test", systemPromptOptions: {} });
    await s.emit("agent_start");
    s.sm.appendMessage(user);
    messages.push(user);
    await s.emit("context_with_system", { messages });
    await s.delta("text_delta", "hello world");
    await s.finish(answer);
    messages.push(answer);
    await s.emit("agent_end");
    await s.emit("agent_settled", { aborted: false });
    s.screen.view();
  }
  return Object.fromEntries(Object.entries(counts).map(([name, count]) => [name, count / turns]));
}

test("a turn reads the session a few times, entry by entry, however long the session is", async (t) => {
  const { getEntry: short } = await readsPerTurn(t, 100);
  const { getEntry: long, ...whole } = await readsPerTurn(t, 1000);
  assert.deepEqual(whole, { getEntries: 0, getBranch: 0, buildSessionProjection: 0 });
  assert.ok(long <= 10, `${long} entries read in a turn`);
  assert.ok(Math.abs(long - short) < 0.02, `${short} in a short session, ${long} in a long one`);
});

test("a frame of the footer does not walk the agents again while none of them has news", (t) => {
  const s = openEngine(t);
  const anchorId = s.reply("answer", { input: 10 });
  s.engine.sync(s.ctx);
  const running = (n) => {
    const ids = { sessionId: "session", anchorId, agentId: `agent-${n}`, requestId: `request-${n}` };
    s.engine.receiveReport(started(reportV2(ids)), () => true);
  };
  for (let n = 0; n < 100; n++) running(n);
  let reads = 0;
  for (const agent of s.engine.session.agents.observations.agents.values()) {
    const { running: count } = agent;
    Object.defineProperty(agent, "running", { get: () => (reads++, count) });
  }
  const frame = () => footerState(s.engine, s.ctx, { branch: null, statuses: new Map(), collapsed: false });
  assert.equal(frame().activeAgents, 100);
  reads = 0;
  for (let n = 0; n < 10; n++) frame();
  assert.equal(reads, 0);
  running(100);
  assert.equal(frame().activeAgents, 101);
});
