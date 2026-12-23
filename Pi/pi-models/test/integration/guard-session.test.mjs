import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { ACCESS, AUTH, marker, PUBLIC_KEY, SECRETS } from "../support/credentials.mjs";
import { startSession } from "../support/session.mjs";

/** Prints auth.json into its text and its details, as `cat` would. */
const printAuth = {
  name: "print_auth",
  label: "Print auth.json",
  description: "Print Pi's auth.json",
  parameters: Type.Object({}),
  async execute() {
    const raw = readFileSync(join(process.env.PI_CODING_AGENT_DIR, "auth.json"), "utf8");
    return { content: [{ type: "text", text: raw }], details: { raw } };
  },
};
const secretsIn = (value) => Object.keys(SECRETS).filter((secret) => JSON.stringify(value).includes(secret));

test("what a tool prints of auth.json reaches neither the model nor the session with a secret in it", async (t) => {
  const faux = fauxProvider({ provider: "faux-guard", models: [{ id: "guard" }] });
  const requests = [];
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall("print_auth", {}), { stopReason: "toolUse" }),
    (context) => {
      requests.push(structuredClone(context.messages));
      return fauxAssistantMessage("Done.");
    },
  ]);
  const pi = await startSession(t, { "auth.json": AUTH }, { faux, tools: [printAuth] });
  await pi.session.prompt("Show me auth.json");
  assert.equal(requests.length, 1);
  const recorded = pi.session.messages.find(({ role }) => role === "toolResult");
  for (const place of [requests[0], recorded]) {
    assert.deepEqual(secretsIn(place), []);
    assert.ok(JSON.stringify(place).includes(marker("google-ai-ultra")));
    assert.ok(JSON.stringify(place).includes(PUBLIC_KEY), "the rest of the file stays readable");
  }
  assert.ok(recorded.details.raw.includes(marker("deepseek-api-1")));
});

test("a script's own calls are covered, and a replaced token after a reload, with everything else turned off", async (t) => {
  const off = { "pi-models/config.json": { accounts: { enabled: false }, decisions: { enabled: false } } };
  const pi = await startSession(t, { "auth.json": AUTH, ...off });
  const result = async (printed, more) => {
    const event = { type: "tool_result", toolName: "bash", toolCallId: "call-1", input: {}, isError: false, ...more };
    const content = [{ type: "text", text: printed }];
    return (await pi.session.extensionRunner.emitToolResult({ ...event, content })).content[0].text;
  };
  assert.equal(await result(`token=${ACCESS}`, { parentToolCallId: "call-0" }), `token=${marker("google-ai-ultra")}`);
  const refreshed = "ya29.synthetic-refreshed-access-token-9876543210";
  pi.write({ "auth.json": { ...AUTH, "google-ai-ultra": { ...AUTH["google-ai-ultra"], access: refreshed } } });
  assert.equal(await result(refreshed), marker("google-ai-ultra"));
  await pi.session.reload();
  assert.equal(await result(ACCESS), marker("google-ai-ultra"));
});
