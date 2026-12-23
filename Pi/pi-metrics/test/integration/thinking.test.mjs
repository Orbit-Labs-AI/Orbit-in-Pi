import assert from "node:assert/strict";
import test from "node:test";
import { agentFolder } from "../support/extension.mjs";
import { metricsSession, reply } from "../support/session.mjs";

const reasoning = { context: { model: { provider: "fixture", id: "model", contextWindow: 1000, reasoning: true } } };

test("Pi's working indicator says that the model thinks, from the prompt to its first output, and is Pi's own otherwise", async (t) => {
  const s = await metricsSession(t, reasoning);
  const { screen, clock } = s;
  await s.emit("session_start");
  assert.equal(screen.working, undefined);
  await s.emit("agent_start");
  assert.match(screen.working, /^\S.*…$/, "before Pi puts its own up");
  await s.emit("context_with_system", { messages: [] });
  clock.tick(4000);
  assert.match(screen.working, /…$/);
  await s.delta("toolcall_delta", "{}");
  await s.emit("message_end", { message: reply({ stopReason: "toolUse" }) });
  clock.tick(5100);
  assert.equal(screen.working, undefined, "a running tool is no thinking");
  await s.emit("context_with_system", { messages: [] });
  assert.match(screen.working, /…$/, "the next request is");
  const agentTool = (type, status) => s.emit("provider_stream_event", { data: { type, toolCallId: "own", status } });
  await agentTool("tool_call", "in_progress");
  clock.tick(6200);
  assert.equal(screen.working, undefined, "nor is a tool Antigravity runs itself");
  await agentTool("tool_call_update", "completed");
  assert.match(screen.working, /…$/);
  await s.emit("agent_end");
  assert.equal(screen.working, undefined, "also when the run ends in the middle, as after Esc");
  await s.emit("agent_settled", { aborted: true });
  assert.equal(clock.timers.size, 0);
});

test("the indicator's settings apply at once, and an ended session leaves Pi's own", async (t) => {
  agentFolder(t, { config: { schema: 1, thinking: { words: "琢磨中" } } });
  const s = await metricsSession(t, reasoning);
  await s.emit("session_start");
  await s.emit("agent_start");
  assert.equal(s.screen.working, "琢磨中…");
  assert.equal(await s.command("set thinking.words 推敲中， 盘算中"), "thinking.words = 推敲中, 盘算中");
  s.clock.tick(5100);
  assert.match(s.screen.working, /^(?:推敲中|盘算中)…$/);
  await s.command("set thinking.indicator off");
  assert.equal(s.screen.working, undefined);
  await s.emit("context_with_system", { messages: [] });
  assert.equal(s.screen.working, undefined);
  await s.command("reset all");
  await s.emit("context_with_system", { messages: [] });
  assert.match(s.screen.working, /^\w.*…$/, "the built-in words again");
  await s.emit("session_shutdown");
  assert.equal(s.screen.working, undefined);
});
