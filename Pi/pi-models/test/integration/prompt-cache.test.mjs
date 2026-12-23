import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { normalizeContext } from "@earendil-works/pi-ai";
import { getApiProvider } from "@earendil-works/pi-ai/compat";
import { promptCacheReport } from "../../../../scripts/pi/prompt-cache.mjs";
import { loadBuiltins } from "../../src/accounts/builtins.ts";
import { oauth } from "../support/accounts.mjs";
import { openAccounts } from "../support/registered.mjs";

const TOOL = {
  name: "read",
  description: "Read a file",
  parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
};
const USAGE = {
  input: 1,
  output: 1,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 2,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};
/** Shaped like a ChatGPT access token: Codex reads the account id from it. */
const CODEX_TOKEN = `e30.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "acct-synthetic" } })).toString("base64url")}.synthetic`;

/** Signed reasoning as the model's API returns it: OpenAI's is the whole reasoning item. */
const signatureOf = (api) =>
  api.startsWith("openai") && api !== "openai-completions"
    ? JSON.stringify({ type: "reasoning", id: "rs_1", summary: [], encrypted_content: "c2lnbmF0dXJl" })
    : "c2lnbmF0dXJl";

/** A tool turn and its answer, both given by `provider`, then a new question. */
function conversation(model, provider) {
  const reply = (content, stopReason) => ({
    role: "assistant",
    api: model.api,
    provider,
    model: model.id,
    usage: USAGE,
    stopReason,
    timestamp: 2,
    content,
  });
  return normalizeContext({
    systemPrompt: "You are a fixture.",
    tools: [TOOL],
    messages: [
      { role: "user", content: "Read a.txt", timestamp: 1 },
      reply(
        [
          { type: "thinking", thinking: "Look at it.", thinkingSignature: signatureOf(model.api) },
          { type: "toolCall", id: "call_1", name: "read", arguments: { path: "a.txt" } },
        ],
        "toolUse",
      ),
      {
        role: "toolResult",
        toolCallId: "call_1",
        toolName: "read",
        content: [{ type: "text", text: "alpha" }],
        isError: false,
        timestamp: 3,
      },
      reply([{ type: "text", text: "It says alpha." }], "stop"),
      { role: "user", content: "And b.txt?", timestamp: 4 },
    ],
  });
}

/** What a provider sends for that conversation: the request body, and the headers that route it to a cache. */
async function requestOf(provider, model, credential, replier = model.provider) {
  let body, headers;
  const reply = await provider
    .streamSimple(model, conversation(model, replier), {
      ...credential,
      sessionId: "session-1",
      reasoning: "high",
      transport: "sse",
      maxRetries: 0,
      onPayload: (payload) => {
        body = structuredClone(payload);
      },
      fetch: async (input, init) => {
        headers = Object.fromEntries(new Headers(init?.headers ?? input.headers));
        return new Response(JSON.stringify({ error: { message: "synthetic refusal" } }), {
          status: 400,
          headers: { "content-type": "application/json" },
        });
      },
    })
    .result();
  assert.ok(body && headers, `${model.provider} sent nothing: ${reply.errorMessage}`);
  return { body, headers };
}

const KEY = { apiKey: "synthetic-key" };

for (const [base, auth, credential] of [
  ["anthropic", "oauth", { apiKey: "sk-ant-oat01-synthetic" }],
  ["anthropic", "api_key", KEY],
  ["openai-codex", "oauth", { apiKey: CODEX_TOKEN }],
  ["openai", "api_key", KEY],
  ["kimi-coding", "api_key", KEY],
  ["deepseek", "api_key", KEY],
  ["minimax-cn", "api_key", KEY],
  ["google", "api_key", KEY],
  ["google-ai-ultra", "oauth", { headers: { Authorization: "Bearer synthetic" } }],
]) {
  test(`an account of ${base} (${auth}) sends exactly its base's request, so it finds and keeps the same prompt cache`, async (t) => {
    const builtin = (await loadBuiltins()).get(base);
    const { provider } = await openAccounts(t, { channels: [{ id: "fixture-sub-2", base, auth, account: "Second" }] });
    const account = provider("fixture-sub-2");
    const model =
      builtin.getModels().find((item) => item.reasoning && getApiProvider(item.api)) ?? builtin.getModels()[0];
    const own = account.getModels().find((item) => item.id === model.id);
    assert.deepEqual(own.promptCache, model.promptCache, "Pi warms the account's cache for as long as the base's");
    assert.deepEqual(await requestOf(account, own, credential), await requestOf(builtin, model, credential));
  });
}

test("an account added while Pi runs counts as the same provider for the earlier ones at once", async (t) => {
  const [first, second, stranger] = ["anthropic-sub-1", "anthropic-sub-2", "deepseek-api-2"];
  const signedIn = { anthropic: oauth("a"), [first]: oauth("b") };
  const channels = [{ id: first, base: "anthropic", auth: "oauth", account: "First" }];
  const { accounts, signIn, provider } = await openAccounts(t, { channels, auth: signedIn });
  const account = provider(first);
  const model = account.getModels().find((item) => item.reasoning);
  const request = async (replier) =>
    (await requestOf(account, model, { apiKey: "sk-ant-oat01-synthetic" }, replier)).body;
  const own = await request(first);
  assert.notDeepEqual(await request(stranger), own, "another provider's reasoning is not sent back");
  signIn({ ...signedIn, [second]: oauth("c") });
  await accounts.apply();
  assert.deepEqual(accounts.find(second).account, "account 2");
  assert.equal(provider(first), account, "the first account was not registered again");
  assert.deepEqual(await request(second), own);
});

test("a session's prompt cache is left alone: Pi keeps it warm, and every request reads the one before", async () => {
  const report = await promptCacheReport([fileURLToPath(new URL("../../index.ts", import.meta.url))]);
  assert.deepEqual(report, { warming: { state: "scheduled", reason: undefined }, lost: [0, 0], errors: [] });
});
