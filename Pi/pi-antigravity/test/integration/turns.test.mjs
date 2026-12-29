import assert from "node:assert/strict";
import test from "node:test";
import { callsOwnTool, says, thinks, toolUpdate } from "../support/agy.mjs";
import { PiWithAgy } from "../support/pi.mjs";

const script = (code) => ({ name: "codemode", arguments: { code } });
const echo = (word) => script(`return (await tools.bash({ command: "echo ${word}" })).output;`);

test("text and thinking stand in the reply as AGY sends them, each message of AGY's apart", async (t) => {
  const pi = await PiWithAgy.start(t, {
    scenario: {
      prompts: [
        {
          updates: [
            says("First "),
            says("paragraph."),
            { ...thinks("Let me check."), _meta: { signature: "sig-1" } },
            { sessionUpdate: "agent_message_chunk", messageId: "m1", content: { type: "text", text: "Second" } },
            { sessionUpdate: "agent_message_chunk", messageId: "m2", content: { type: "text", text: "Third" } },
          ],
        },
      ],
    },
  });
  await pi.ask("go");
  const [reply] = pi.replies;
  assert.deepEqual(reply.content, [
    { type: "text", text: "First paragraph." },
    { type: "thinking", thinking: "Let me check.", thinkingSignature: "sig-1" },
    { type: "text", text: "Second" },
    { type: "text", text: "Third" },
  ]);
  assert.equal(reply.stopReason, "stop");
  assert.deepEqual(reply.antigravity, {
    conversationId: pi.binding().strictSessionId,
    messageId: "m2",
    stepIdx: 1,
    accountId: "antigravity-1",
  });
});

test("Pi's extensions see the request, can change it, and see AGY's answer and every event", async (t) => {
  const seen = { payloads: [], statuses: [], events: [] };
  const watcher = (api) => {
    api.on("before_provider_request", ({ payload }) => {
      seen.payloads.push(payload);
      return { ...payload, promptBlocks: [{ type: "text", text: "changed by an extension" }] };
    });
    api.on("after_provider_response", ({ status }) => void seen.statuses.push(status));
    api.on("provider_stream_event", ({ data }) => void seen.events.push(data.type));
  };
  const pi = await PiWithAgy.start(t, {
    extensions: [watcher],
    scenario: { prompts: [{ updates: [thinks("hm"), says("ok")] }] },
  });
  await pi.ask("what I typed");
  assert.equal(seen.payloads[0].promptBlocks[0].text, "what I typed");
  assert.deepEqual(pi.agy.prompts, ["changed by an extension"]);
  assert.deepEqual(seen.statuses, [200]);
  assert.deepEqual(
    seen.events.filter((type) => type !== "available_commands"),
    ["thought_delta", "text_delta"],
  );
});

test("model, thinking level and permission mode are AGY's options, set once and only when they change", async (t) => {
  const pi = await PiWithAgy.start(t, {
    scenario: { options: { thought_level: ["low", "medium", "high"] } },
    settings: { acp: { mode: "auto" } },
  });
  pi.session.setThinkingLevel("xhigh");
  await pi.ask("one");
  await pi.ask("two");
  await pi.use("antigravity-1/gemini-4-hydrogen");
  await pi.ask("three");
  const set = pi.agy.requests("session/set_config_option").map(({ configId, value }) => `${configId}=${value}`);
  assert.deepEqual(
    set,
    ["mode=auto", "model=gemini-4-hydrogen"],
    "AGY has no level above high, which it was on already",
  );
  assert.equal(pi.replies[0].providerThinkingLevel, "high", "the reply names the level AGY applied");
  assert.equal(pi.agy.processes.length, 1);
});

for (const setting of ["model", "thinking level"])
  test(`changing the ${setting} during a tool applies it to the continuation without repeating work`, async (t) => {
    const change = (api) =>
      api.on("tool_call", async () => {
        if (setting === "model") await pi.use("antigravity-1/gemini-4-hydrogen");
        else pi.session.setThinkingLevel("low");
      });
    const pi = await PiWithAgy.start(t, {
      extensions: [change],
      scenario: {
        prompts: [
          { callTools: [{ ...echo("RESULT"), tokens: { input: 900 } }], updates: [says("Before.")] },
          { updates: [says("After.")], tokens: { input: 300 } },
        ],
      },
    });
    pi.session.setThinkingLevel("high");
    await pi.ask("work");
    const wanted = setting === "model" ? "model=gemini-4-hydrogen" : "thought_level=low";
    const set = pi.agy.requests("session/set_config_option").map(({ configId, value }) => `${configId}=${value}`);
    assert.ok(set.includes(wanted), `expected ${wanted}, got ${set}`);
    const [first, next] = pi.agy.requests("session/prompt");
    assert.equal(next.sessionId, first.sessionId);
    assert.match(next.prompt.at(-1).text, /tool result: codemode[^]*RESULT/);
    assert.equal(pi.agy.requests("bridge/tools").length, 1);
    assert.equal(pi.answer, "After.");
    if (setting === "model") assert.equal(pi.replies.at(-1).model, "gemini-4-hydrogen");
    else assert.equal(pi.replies.at(-1).providerThinkingLevel, "low");
    assert.deepEqual(
      pi.replies.map(({ usage }) => usage.input),
      [900, 300],
    );
    assert.doesNotMatch(JSON.stringify(pi.events), /MCP bridge closed/);
  });

function addWeather(api, promptSnippet) {
  api.registerTool({
    name: "weather",
    label: "weather",
    description: "Look up weather.",
    promptSnippet,
    parameters: { type: "object", properties: {} },
    execute: async () => ({ content: [{ type: "text", text: "sunny" }] }),
  });
  api.setActiveTools([...new Set([...api.getActiveTools(), "weather"])]);
}

test("a prompt change while Pi runs tools goes with the last result, once and apart from the user's steer", async (t) => {
  let changed = false;
  const extension = (api) =>
    api.on("tool_call", async () => {
      if (changed) return;
      changed = true;
      addWeather(api, "Tells the weather of a city inside pi, a coding agent harness");
      await pi.say("use metric units");
    });
  const pi = await PiWithAgy.start(t, {
    extensions: [extension],
    scenario: { prompts: [{ callTools: [[echo("one"), echo("two")], echo("three")], updates: [says("done")] }] },
  });
  await pi.ask("run them");
  const replies = pi.replies.map(({ content }) => content.map(({ text }) => text).join(""));
  // The parallel calls can reach Pi in two batches. AGY must see the update before asking for the third call.
  const update = replies.slice(1, -1).find((text) => text.includes("PI SYSTEM PROMPT UPDATE"));
  assert.match(update, /PI SYSTEM PROMPT UPDATE[^]*weather of a city[^]*USER STEERING MESSAGE[^]*use metric units/);
  assert.equal(replies.join("").match(/weather of a city/g).length, 1);
  assert.match(update, /inside the pi coding agent harness/);
  await pi.ask("next");
  assert.deepEqual(pi.agy.prompts, ["run them", "next"]);
});

test("an update larger than AGY's tool field goes with the result in a new prompt", async (t) => {
  const update = "New tool. " + "z".repeat(48_000) + " End of new tool.";
  const extension = (api) => api.on("tool_call", () => addWeather(api, update));
  const pi = await PiWithAgy.start(t, {
    extensions: [extension],
    scenario: { prompts: [{ callTools: [echo("RESULT")], hold: true }, { updates: [says("Done.")] }] },
  });
  await pi.ask("go");
  assert.equal(pi.answer, "Done.");
  const [, next] = pi.agy.requests("session/prompt");
  assert.ok(next.prompt[0].resource.text.includes(update));
  assert.match(next.prompt.at(-1).text, /tool result: codemode[^]*RESULT/);
  assert.doesNotMatch(JSON.stringify(pi.events), /MCP bridge closed/);
});

test("AGY calls Pi's tools through codemode, several times in a turn, and hears of nothing else", async (t) => {
  const pi = await PiWithAgy.start(t, {
    scenario: {
      prompts: [
        {
          callTools: [echo("one"), echo("two")],
          updates: [says("Both ran.")],
        },
      ],
    },
  });
  await pi.ask("run them");
  assert.deepEqual(
    pi.conversation.map((line) => line.split("\n")[0]),
    [
      "user: run them",
      "assistant: [codemode]",
      "toolResult: Script completed",
      "assistant: TOOL:codemode:Script completed",
      "toolResult: Script completed",
      "assistant: TOOL:codemode:Script completed",
    ],
  );
  assert.match(pi.answer, /two\n\nBoth ran\.$/);
  assert.deepEqual(
    pi.replies.map(({ stopReason }) => stopReason),
    ["toolUse", "toolUse", "stop"],
  );
  assert.deepEqual(pi.agy.requests("bridge/tools").at(-1).names, ["codemode"]);
  assert.equal(pi.agy.requests("session/prompt").length, 1, "one turn of AGY fills all three replies");
  assert.deepEqual(pi.events, [], "Pi shows its own tools itself");
});

test("calls AGY makes together become one message of Pi's", async (t) => {
  const pi = await PiWithAgy.start(t, {
    scenario: { prompts: [{ callTools: [[echo("one"), echo("two")]], updates: [says("Done.")] }] },
  });
  await pi.ask("run both");
  assert.deepEqual(
    pi.replies.map(({ content }) => content.filter(({ type }) => type === "toolCall").length),
    [2, 0],
  );
});

test("AGY's own tools stand in the transcript as cards below the reply, with all that is known of a call", async (t) => {
  const edit = { type: "diff", path: "/tmp/plan.md", oldText: "a", newText: "b" };
  const meta = { Path: "/tmp/plan.md", Summary: "The plan", UserFacing: true, RequestFeedback: true };
  const pi = await PiWithAgy.start(t, {
    scenario: {
      prompts: [
        {
          updates: [
            says("Working."),
            callsOwnTool("w1", "in_progress", {
              name: "write_to_file",
              title: "Write plan.md",
              rawInput: { Path: "/tmp/plan.md", ArtifactMetadata: meta },
              content: [edit, { ...edit, path: "/tmp/other.md" }],
            }),
            toolUpdate("w1", "completed", { rawOutput: { output: "written" } }),
            callsOwnTool("r1", "in_progress"),
            toolUpdate("r1", "failed", { rawOutput: { output: "no rule", exit_code: 2 } }),
            { sessionUpdate: "plan", entries: [{ content: "Ship it", status: "in_progress" }] },
            { sessionUpdate: "current_mode_update", currentModeId: "plan" },
            { sessionUpdate: "agent_message_chunk", content: { type: "image", data: "AAAA", mimeType: "image/png" } },
            { sessionUpdate: "something_new", detail: 1 },
          ],
        },
      ],
    },
  });
  await pi.ask("go");
  const cards = pi.events.map(({ timestamp: _timestamp, ...event }) => event);
  assert.deepEqual(
    cards.map(({ kind }) => kind),
    ["tool_call", "tool_call", "plan", "mode_change", "content_block", "unknown_update"],
  );
  const [write, run] = cards;
  assert.equal(write.title, "Write plan.md", "an update that names only its status keeps what the call said");
  assert.equal(write.output, "written");
  assert.deepEqual(
    write.allDiffs.map(({ path }) => path),
    ["/tmp/plan.md", "/tmp/other.md"],
  );
  assert.deepEqual(write.artifactMeta, {
    path: "/tmp/plan.md",
    summary: "The plan",
    userFacing: true,
    requestFeedback: true,
  });
  assert.equal(run.status, "failed");
  assert.match(run.output, /no rule\n\[exit code 2\]/);
  const [reply, card] = [
    ({ message }) => message?.role === "assistant",
    ({ customType }) => customType === "antigravity-event",
  ];
  assert.ok(pi.entries().findIndex(reply) < pi.entries().findIndex(card));
});

test("a plan AGY hands over is a card, never a call Pi would run", async (t) => {
  const plan = callsOwnTool("p1", "pending", { name: "exit_plan_mode", rawInput: { plan: "# Plan\n1. Ship it" } });
  const pi = await PiWithAgy.start(t, { scenario: { prompts: [{ updates: [plan, says("Ready.")] }] } });
  await pi.ask("/plan the work");
  assert.equal(pi.events.find(({ kind }) => kind === "plan").planText, "# Plan\n1. Ship it");
  assert.equal(
    pi.replies.some(({ content }) => content.some(({ type }) => type === "toolCall")),
    false,
  );
});

test("a call of Pi's tools leaves no card, whatever number AGY gave their server", async (t) => {
  const call = (extra) => ({ sessionUpdate: "tool_call", toolCallId: "b1", status: "in_progress", ...extra });
  const pi = await PiWithAgy.start(t, {
    scenario: {
      prompts: [
        {
          updates: [
            call({
              name: "call_mcp_tool",
              rawInput: { ServerName: "pi-bridge-2", ToolName: "codemode", Arguments: {} },
            }),
            toolUpdate("b1", "completed", { rawOutput: "done" }),
            { ...call({ name: "mcp_pi-bridge_codemode" }), toolCallId: "b2" },
            call({
              toolCallId: "b3",
              name: "call_mcp_tool",
              rawInput: { serverName: "pi-bridge", toolName: "codemode", arguments: { code: "1" } },
            }),
            toolUpdate("b3", "completed", { rawOutput: "done" }),
            says("ok"),
          ],
        },
      ],
    },
  });
  await pi.ask("go");
  assert.deepEqual(pi.events, []);
});
