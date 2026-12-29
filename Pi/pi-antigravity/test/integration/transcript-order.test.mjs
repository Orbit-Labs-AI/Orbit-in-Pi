import assert from "node:assert/strict";
import test from "node:test";
import { plainTheme, recordingPi } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { registerRenderers } from "../../src/transcript/renderers.ts";
import { callsOwnTool, says, toolUpdate } from "../support/agy.mjs";
import { ACCOUNT, PiWithAgy } from "../support/pi.mjs";
import { user } from "../support/transcript.mjs";

async function beside(pi, sessionId = pi.sessionId) {
  const { modelRuntime, model } = pi.session;
  const request = { systemPrompt: "Summarize.", messages: [user("summary")] };
  const reply = await modelRuntime.completeSimple(model, request, { sessionId, cacheRetention: "none" });
  assert.equal(reply.stopReason, "stop", reply.errorMessage);
}

test("a one-off request keeps its newest cards for its own session, not the one on screen, and says how many it left out", async (t) => {
  const updates = Array.from({ length: 210 }, (_, index) => ({ sessionUpdate: "note-" + index }));
  const pi = await PiWithAgy.start(t, {
    scenario: { prompts: [{ match: "summary", updates: [...updates, says("Done.")] }] },
  });
  await pi.ask("first");
  const { sessionId } = pi;
  const file = pi.session.sessionFile;
  await pi.runtime.newSession();
  await beside(pi, sessionId);
  await pi.ask("unrelated");
  assert.deepEqual(pi.events, []);
  await pi.runtime.switchSession(file);
  await pi.ask("back again");
  const [left, ...kept] = pi.events;
  assert.match(left.text, /^The first 10 steps of this turn/);
  assert.deepEqual(
    kept.map(({ name }) => name),
    updates.slice(-200).map(({ sessionUpdate }) => sessionUpdate),
  );
});

test("a compaction includes pending edits in their original order, once per call, even before a new turn", async (t) => {
  const edit = { type: "diff", path: "/work/plan.md", newText: "done" };
  const updates = [
    callsOwnTool("edit", "pending", { name: "edit_file" }),
    toolUpdate("edit", "in_progress", { rawOutput: "partial" }),
    { sessionUpdate: "plan", entries: [{ content: "Check the plan" }] },
    toolUpdate("edit", "completed", { content: [edit] }),
    says("Done."),
  ];
  const pi = await PiWithAgy.start(t, {
    scenario: { prompts: [{ match: "summary", updates }] },
    piSettings: { compaction: { enabled: false, keepRecentTokens: 1 } },
  });
  await pi.ask("first");
  await pi.ask("second");
  await beside(pi);
  assert.deepEqual(pi.events, []);
  const { details } = await pi.session.compact();
  assert.deepEqual(details.modifiedFiles, [edit.path]);
  assert.deepEqual(
    pi.events.map(({ kind }) => kind),
    ["tool_call", "plan"],
  );
  assert.equal(pi.events[0].status, "completed");
});

test("a call AGY announced and then never made leaves no card, and nothing above the editor", async (t) => {
  const edit = { type: "diff", path: "/work/plan.md", newText: "done" };
  const never = { rawOutput: { error: "Tool was approved but never executed" } };
  const updates = [
    callsOwnTool("edit", "pending", { name: "edit_file", content: [edit] }),
    callsOwnTool("run", "completed"),
    toolUpdate("edit", "failed", never),
    says("Done."),
  ];
  const pi = await PiWithAgy.start(t, { scenario: { prompts: [{ updates }] } });
  await pi.ask("go");
  assert.deepEqual(
    pi.events.map(({ name }) => name),
    ["run_command"],
  );
  assert.deepEqual(pi.widget, []);
});

test("a side question reports only the new steps of its fork, once, to the session that asked", async (t) => {
  const pi = await PiWithAgy.start(t, {
    scenario: {
      prompts: [
        { tokens: [{ input: 50_000 }, { input: 60_000 }], updates: [says("Main answer.")] },
        { tokens: { input: 400, output: 20 }, updates: [says("Side answer.")] },
      ],
    },
  });
  const observed = pi.metrics();
  await pi.ask("main");
  await pi.ask("/agy btw why?");
  const fork = pi.agy.requests("session/prompt")[1].sessionId;
  await pi.ask("continue");
  assert.notEqual(pi.binding().strictSessionId, fork);
  assert.deepEqual(
    observed.map(({ sessionId, childSessionId, provider, inputTokens, outputTokens }) => [
      sessionId,
      childSessionId,
      provider,
      inputTokens,
      outputTokens,
    ]),
    [[pi.sessionId, fork, ACCOUNT, 400, 20]],
  );
});

test("opening an older transcript draws the Swarm call without an empty roster beside it", () => {
  const host = recordingPi();
  registerRenderers(host.pi);
  const card = (data) => host.renderers.get("orbit-agy-event")({ data }, { expanded: false }, plainTheme);
  const tool = { name: "swarm", args: { action: "add", name: "reader" } };
  assert.equal(card({ kind: "swarm_activity", ...tool }), undefined, "not even a blank row");
  const [row] = card({ kind: "tool_call", ...tool, status: "completed" }).render(80);
  assert.equal(row.trim(), "✓ AGY  swarm add reader");
});
