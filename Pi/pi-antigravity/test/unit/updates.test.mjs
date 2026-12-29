import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  decodePromptResult,
  decodeSessionNotification,
  decodeSessionResult,
  parsePermissionRequest,
  sessionTitle,
} from "../../src/acp/decode.ts";
import { AcpAuthError, isSessionNotFoundError, translateAcpError } from "../../src/acp/errors.ts";
import { JsonRpcResponseError, JsonRpcTimeoutError } from "../../src/acp/jsonrpc.ts";
import { callState } from "../../src/acp/tool-calls.ts";
import { askQuestionsOf } from "../../src/acp/tool-details.ts";
import { parseAcpUpdate } from "../../src/acp/updates.ts";
import { addAcpPromptUsage, endingOf, parseAcpPromptUsage } from "../../src/acp/usage.ts";
import { toolUpdate } from "../support/agy.mjs";

const call = (extra) => parseAcpUpdate({ sessionUpdate: "tool_call", toolCallId: "t1", ...extra });
const news = (status, extra) => parseAcpUpdate(toolUpdate("t1", status, extra));

test("text and thinking are pieces of the reply; anything else in one is a block of its own", () => {
  const chunk = (kind, content, extra) => parseAcpUpdate({ sessionUpdate: `agent_${kind}_chunk`, content, ...extra });
  assert.deepEqual(chunk("message", { type: "text", text: "Hello " }, { messageId: "m1" }), {
    type: "text_delta",
    delta: "Hello ",
    messageId: "m1",
  });
  assert.deepEqual(chunk("thought", { type: "text", text: "hm", signature: "sig" }), {
    type: "thought_delta",
    delta: "hm",
    signature: "sig",
  });
  const link = { type: "resource_link", uri: "file:///tmp/chart.svg", name: "chart.svg", extra: 1 };
  assert.deepEqual(chunk("message", link), { type: "content_block", block: link }, "with every field AGY gave it");
});

const BRIDGED = [
  [
    "the codemode-only carrier's wrapper",
    { name: "call_mcp_tool", rawInput: { ServerName: "pi-bridge", ToolName: "codemode", Arguments: { code: "1" } } },
  ],
  [
    "the wrapper even when its inner arguments have a server of their own",
    {
      name: "call_mcp_tool",
      rawInput: { serverName: "pi-bridge", toolName: "codemode", arguments: { serverName: "remote" } },
    },
  ],
  [
    "the declared name of the other profile",
    { name: "mcp_pi-bridge_codemode", rawInput: { code: "1", toolSummary: "Run" } },
  ],
  ["a server AGY has numbered", { name: "mcp_pi-bridge-2_codemode", rawInput: { code: "1" } }],
  ["the metadata of a call", { name: "codemode", _meta: { mcp: { server: "pi-bridge", tool: "codemode" } } }],
];
for (const [name, update] of BRIDGED)
  test(`a call of Pi's tools is told by ${name}`, () => {
    const { name: called, isBridgeCall, mcpServer } = call({ status: "pending", ...update });
    assert.deepEqual([called, isBridgeCall, /^pi-bridge/.test(mcpServer)], ["codemode", true, true]);
  });

test("a call of another server, or of a tool of AGY's own, is none of Pi's", () => {
  const foreign = call({ name: "mcp_github_search", rawInput: { query: "x" } });
  assert.deepEqual([foreign.name, foreign.mcpServer, foreign.isBridgeCall], ["mcp_github_search", "github", undefined]);
  const wrapped = call({
    name: "call_mcp_tool",
    rawInput: { serverName: "external", toolName: "lookup", arguments: { serverName: "pi-bridge" } },
  });
  assert.deepEqual([wrapped.name, wrapped.mcpServer, wrapped.isBridgeCall], ["lookup", "external", undefined]);
  assert.deepEqual(
    [call({ title: "Running make", kind: "execute" }).name, call({ kind: "edit" }).name],
    ["make", "edit"],
  );
});

test("the output of a tool is read from its text, its result object or its error, with the exit code", () => {
  const outputs = [
    [{ rawOutput: { output: "ok\n", exit_code: 0 } }, "ok\n"],
    [{ rawOutput: { output: "boom", exit_code: 2 } }, "boom\n[exit code 2]"],
    [{ rawOutput: { exit_code: 1 } }, "Command exited with code 1"],
    [{ rawOutput: { error: "permission denied" } }, "permission denied"],
    [{ content: [{ type: "content", content: { type: "text", text: "exact" } }], rawOutput: "raw" }, "exact"],
    [{ rawOutput: { rows: 3 } }, '{"rows":3}'],
    [{}, undefined],
  ];
  for (const [extra, expected] of outputs) assert.equal(news("completed", extra).output, expected);
  for (const [extra, expected] of outputs) assert.equal(call({ status: "completed", ...extra }).output, expected);
  assert.equal(call({ status: "pending", content: [{ type: "text", text: "Run make?" }] }).output, undefined);
  assert.equal(news("failed").output, "tool failed");
});

test("a call AGY approved and then never made is over, and no failure", () => {
  const { status, output } = news("failed", { rawOutput: { error: "Tool was approved but never executed" } });
  assert.deepEqual([callState(status), output], ["not made", undefined]);
});

test("a call AGY hands on for one of its agents names the agent's conversation", () => {
  const id = randomUUID();
  assert.equal(call({ toolCallId: `${id}:call_12` }).agentId, id);
  assert.equal(news("completed", { toolCallId: `${id}:call_12` }).agentId, id);
  for (const own of ["call_12", "functions.read:0", id]) assert.equal(call({ toolCallId: own }).agentId, undefined);
});

test("every edit of a call is kept", () => {
  const { diffs } = news("completed", {
    content: [
      { type: "diff", path: "src/a.ts", oldText: "a", newText: "A" },
      { type: "diff", path: "src/b.ts", newText: "" },
      { type: "diff", newText: "without a file" },
    ],
  });
  assert.deepEqual(diffs, [
    { path: "src/a.ts", oldText: "a", newText: "A" },
    { path: "src/b.ts", newText: "" },
  ]);
});

test("the questions of ask_question are read in every spelling AGY uses", () => {
  const args = {
    Questions: [
      { question: "Color?", options: ["Red", { label: "Blue" }] },
      { Question: "Targets?", Options: [{ value: "Mac" }, { text: "Both" }], multi_select: true },
      { options: ["no question"] },
    ],
  };
  assert.deepEqual(askQuestionsOf("ask_question", args), [
    { question: "Color?", options: ["Red", "Blue"] },
    { question: "Targets?", options: ["Mac", "Both"], isMultiSelect: true },
  ]);
  assert.equal(askQuestionsOf("swarm", args), undefined);
});

test("plans, windows, commands and modes are read, and news of a kind nobody here knows is kept as it came", () => {
  const read = (sessionUpdate, extra) => parseAcpUpdate({ sessionUpdate, ...extra });
  assert.deepEqual(
    read("plan", { entries: [{ content: "Audit", status: "in_progress", priority: "high" }, {}] }).entries,
    [{ content: "Audit", status: "in_progress", priority: "high" }],
  );
  assert.deepEqual(read("usage_update", { used: 0, size: 1_048_576 }), {
    type: "usage_update",
    used: 0,
    size: 1_048_576,
  });
  const commands = [{ name: "swarm", description: "Run one", input: { hint: "<task>" } }];
  const invalid = [{}, { name: "two words" }, { name: "change\n/goal" }, { name: "\x1b[31mred" }];
  assert.deepEqual(
    read("available_commands_update", { availableCommands: [...commands, ...invalid] }).commands,
    commands,
  );
  assert.equal(read("available_commands_update", {}), undefined, "not a list refusing every command");
  assert.deepEqual(read("available_commands_update", { availableCommands: [] }).commands, []);
  assert.deepEqual(read("current_mode_update", { currentModeId: "plan" }), { type: "mode_update", mode: "plan" });
  assert.equal(read("config_option_update", {}), undefined, "the connection keeps these itself");
  const preview = { sessionUpdate: "future_preview", uri: "file:///a.png" };
  assert.deepEqual(parseAcpUpdate(preview), { type: "unknown_update", sessionUpdate: "future_preview", raw: preview });
  for (const none of [null, "x", {}, { sessionUpdate: 3 }]) assert.equal(parseAcpUpdate(none), undefined);
});

test("only a session's own update names it, and its title comes from one kind of update", () => {
  const update = { sessionUpdate: "session_info_update", title: " Fix the login redirect " };
  assert.deepEqual(decodeSessionNotification({ sessionId: "conv-1", update }), { sessionId: "conv-1", update });
  assert.deepEqual(decodeSessionNotification({ sessionId: 7, update: "x" }), {});
  assert.equal(sessionTitle(update), "Fix the login redirect");
  assert.equal(sessionTitle({ sessionUpdate: "plan", title: "Plan" }), undefined);
});

test("the answer that opens a session has its id, its options and the account's plan", () => {
  const configOptions = [{ id: "mode", currentValue: "default" }];
  const tier = { name: " Example Plan ", id: "example-tier" };
  assert.deepEqual(decodeSessionResult({ sessionId: "conv-1", configOptions, _meta: { antigravity: { tier } } }), {
    sessionId: "conv-1",
    configOptions,
    planTier: "Example Plan",
  });
  assert.deepEqual(decodeSessionResult({ sessionId: "" }), {});
  assert.deepEqual(decodeSessionResult(undefined), {});
});

test("a prompt that ended without a reason ended well; one without a valid answer, or for an unknown reason, did not", () => {
  const ending = (raw) => endingOf(decodePromptResult(raw).stopReason);
  assert.deepEqual(
    [{}, { stopReason: "end_turn" }, { stopReason: "max_tokens" }].map((raw) => ending(raw).status),
    ["ok", "ok", "ok"],
  );
  assert.equal(ending({ stopReason: "cancelled" }).status, "aborted");
  for (const raw of [null, "x", { stopReason: 123 }, { stopReason: "refusal" }, { stopReason: "max_turn_requests" }])
    assert.equal(ending(raw).status, "error");
  assert.match(
    ending({ stopReason: "pause_turn" }).error,
    /unknown stop reason \(pause_turn\)/,
    "it may be a reply cut short",
  );
  assert.equal(ending({ stopReason: "constructor" }).status, "error");
});

test("what a steered turn used is the sum of its prompts, and an incomplete count is none", () => {
  const first = parseAcpPromptUsage({
    inputTokens: 1000,
    outputTokens: 50,
    totalTokens: 1050,
    cachedReadTokens: 20_000,
  });
  const second = parseAcpPromptUsage({
    inputTokens: 91,
    outputTokens: 9,
    totalTokens: 100,
    thoughtTokens: 4,
    extra: 1,
  });
  assert.deepEqual(addAcpPromptUsage(first, second), {
    inputTokens: 1091,
    outputTokens: 59,
    totalTokens: 1150,
    cachedReadTokens: 20_000,
    thoughtTokens: 4,
  });
  assert.equal(parseAcpPromptUsage({ inputTokens: 1, outputTokens: 2 }), undefined);
});

test("a request for permission keeps its options, all of its arguments, and why AGY asks", () => {
  const toolCall = {
    toolCallId: "t",
    name: "run_command",
    title: "rm",
    kind: "execute",
    rawInput: { CommandLine: "rm -rf /tmp/foo" },
    content: [1],
  };
  const verdict = { decision: "escalated", mode: "accept-edits", trigger: { type: "default_fallback" } };
  const options = [{ optionId: "a", kind: "allow_once", name: "Allow", more: 1 }, "x"];
  const expected = {
    sessionId: "s",
    options: [{ optionId: "a", kind: "allow_once", name: "Allow" }],
    toolCall: { ...toolCall, args: toolCall.rawInput },
    autoReview: verdict,
  };
  const places = [
    { toolCall, _meta: { antigravity: { autoReview: verdict } } },
    { toolCall, autoReview: verdict },
    { toolCall: { ...toolCall, _meta: { antigravity: { autoReview: verdict } } } },
  ];
  for (const place of places) assert.deepEqual(parsePermissionRequest({ sessionId: "s", options, ...place }), expected);
  const { rawInput, ...call } = toolCall;
  for (const variant of [
    { ...call, args: rawInput },
    { ...toolCall, args: { CommandLine: "old" } },
  ]) {
    assert.deepEqual(parsePermissionRequest({ toolCall: variant }).toolCall, expected.toolCall);
  }
  assert.deepEqual(parsePermissionRequest(null), { options: [] });
});

const refused = (message, data, code = -32000) => new JsonRpcResponseError({ code, message, data });

test("a missing sign-in is told apart from a refusal, with the command that helps", () => {
  const signedOut = translateAcpError("session/new", refused("not logged in; sign in first"), "antigravity-2");
  assert.ok(signedOut instanceof AcpAuthError);
  assert.match(signedOut.message, /Run \/agy login antigravity-2/);
  const policy = translateAcpError(
    "session/new",
    refused("HTTP 403 permission denied by organization policy for oauth client"),
  );
  assert.equal(policy instanceof AcpAuthError, false);
  assert.ok(
    translateAcpError("session/new", refused("403: missing scope, please sign in again")) instanceof AcpAuthError,
  );
});

test("AGY's own words count where the protocol's say nothing, and a slow start names what to check", () => {
  assert.equal(
    translateAcpError("session/prompt", refused("Internal error", { message: "RESOURCE_EXHAUSTED: quota" })).message,
    "RESOURCE_EXHAUSTED: quota",
  );
  assert.equal(
    translateAcpError("session/prompt", refused("Internal error", { message: "" })).message,
    "Internal error",
  );
  assert.match(
    translateAcpError("session/new", new JsonRpcTimeoutError("session/new", 5)).message,
    /check Google sign-in/,
  );
  assert.doesNotMatch(
    translateAcpError("session/prompt", new JsonRpcTimeoutError("session/prompt", 5)).message,
    /sign-in/,
  );
});

test("a conversation AGY does not have is told by its code or by its words", () => {
  assert.equal(isSessionNotFoundError(refused("x", undefined, -32002)), true);
  for (const said of ["trajectory not found", 'session "abc" not found', "Conversation abc-1 not found"])
    assert.equal(isSessionNotFoundError(new Error(said)), true, said);
  assert.equal(isSessionNotFoundError(new Error("file not found")), false);
});
