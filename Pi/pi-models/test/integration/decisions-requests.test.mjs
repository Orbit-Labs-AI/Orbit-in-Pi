import assert from "node:assert/strict";
import test from "node:test";
import { setEnv, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { KeyPool } from "../../src/decisions/key-pool.ts";
import { decisionsProvider } from "../../src/decisions/provider.ts";
import { AuthFile } from "../../src/host/auth-file.ts";
import { apiKey } from "../support/accounts.mjs";
import { CONTEXT, decisionsServer, REPLY, scriptedFetch } from "../support/decisions.mjs";

const TWO_KEYS = { "google-api-1": apiKey("k1"), "google-api-2": apiKey("k2") };

/** The provider over an auth.json; `ask` sends CONTEXT and lets the script answer. */
function setup(t, slots = TWO_KEYS) {
  setEnv(t, { GEMINI_API_KEY: undefined });
  const clock = { now: 0 };
  const names = { own: "google-decisions", fallback: "google", patterns: () => ["google-api-*"] };
  const auth = new AuthFile(writeFiles(tempDir(t), { "auth.json": slots }));
  const provider = decisionsProvider(
    new KeyPool(auth, names, () => clock.now),
    () => 30_000,
    async () => undefined,
  );
  const [model] = provider.getAllModels();
  const ask = async (script, options = {}) => {
    const { fetch, calls } = scriptedFetch(...script);
    const result = await provider.classify(model, CONTEXT, { fetch, ...options });
    return { result, calls, keys: calls.map(({ key }) => key), error: result.errorMessage };
  };
  return { provider, model, ask, clock };
}

const failure = (status, error, headers) => ({ status, body: { error }, headers });

test("a request goes to /decisions with the pool's key, and its answers come back with tokens and their price", async (t) => {
  const { ask, provider } = setup(t);
  assert.deepEqual(provider.getModels(), [], "it is no chat model");
  const { result, calls } = await ask([{}], { apiKey: "what Pi resolved" });
  assert.equal(result.stopReason, "stop", result.errorMessage);
  const [{ url, key, headers, body }, ...more] = calls;
  assert.deepEqual(
    [url, key, headers.get("content-type"), more],
    ["https://generativelanguage.googleapis.com/v1beta/decisions", "k1", "application/json", []],
  );
  assert.deepEqual([body.model, body.input], ["gemini-decision-1", JSON.stringify(CONTEXT.state)]);
  assert.deepEqual(Object.keys(result.answers), ["ok", "kind/of", "tone"]);
  assert.deepEqual([result.usage.input, result.usage.totalTokens], [200, 200]);
  assert.ok(Math.abs(result.usage.cost.total - 0.00002) < 1e-12, "$0.10 for a million tokens");
  assert.deepEqual([result.provider, result.model], ["google-decisions", "gemini-decision-1"]);
});

test("out-of-range answers and missing or unknown choices fail the whole classification without retrying", async (t) => {
  const { ask } = setup(t);
  for (const [name, changes] of [
    ["ok", { noul: 2 }],
    ["ok", { noul: -0.1 }],
    ["ok", { confidence: 2 }],
    ["q1_kind_of", { choice: "other" }],
    ["q1_kind_of", { confidence: 1.1 }],
    ["q1_kind_of", { probabilities: { ci: 1 } }],
    ["q1_kind_of", { probabilities: { ci: 1, other: 0 } }],
    ["q1_kind_of", { probabilities: { ci: 1, chat: 0, other: 0 } }],
    ["q1_kind_of", { probabilities: { ci: 1.1, chat: -0.1 } }],
    ["tone", { confidence: -1 }],
    ["tone", { score: 3 }],
    ["tone", { score: -1 }],
  ]) {
    const answers = { ...REPLY.answers, [name]: { ...REPLY.answers[name], ...changes } };
    const { result, calls, error } = await ask([{ body: { answers } }]);
    assert.deepEqual([result.stopReason, result.answers, calls.length], ["error", {}, 1], JSON.stringify(changes));
    assert.ok(error.includes(name === "q1_kind_of" ? "kind/of" : name));
  }
});

test("images follow the state", async (t) => {
  const { provider, model } = setup(t);
  const { fetch, calls } = scriptedFetch({});
  const images = [{ type: "image", data: "AAAA", mimeType: "image/png" }];
  await provider.classify(model, { ...CONTEXT, images }, { fetch });
  assert.deepEqual(calls[0].body.input, [
    { type: "text", text: JSON.stringify(CONTEXT.state) },
    { type: "image", data: "AAAA", mime_type: "image/png" },
  ]);
});

for (const [what, response, restMs] of [
  ["a rate limit", failure(429, { code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota exceeded" }), 60_000],
  ["a rate limit with Retry-After", failure(429, { message: "Slow down" }, { "retry-after": "120" }), 120_000],
  ["a rate limit of days", failure(429, { message: "Slow down" }, { "retry-after": "90000" }), 600_000],
  ["a refused key", failure(403, { message: "Forbidden" }), 300_000],
  [
    "a key Google calls invalid with status 400",
    failure(400, { status: "INVALID_ARGUMENT", message: "No.", details: [{ reason: "API_KEY_INVALID" }] }),
    300_000,
  ],
  ["a key only Google's message calls invalid", failure(400, { message: "API key expired. Renew it." }), 300_000],
  ["a server error", { status: 503, body: "upstream unavailable" }, 15_000],
  ["a lost connection", new Error("socket hang up"), 15_000],
]) {
  test(`${what} moves on to the next key, and the first one rests ${restMs / 1000} seconds`, async (t) => {
    const { ask, clock } = setup(t);
    const { result, keys } = await ask([response, {}]);
    assert.deepEqual([result.stopReason, keys], ["stop", ["k1", "k2"]]);
    // Requests take turns, so every second one would start with k1.
    const startsWithFirst = async () => [(await ask([{}])).keys[0], (await ask([{}])).keys[0]].includes("k1");
    clock.now = restMs - 1;
    assert.equal(await startsWithFirst(), false);
    clock.now = restMs;
    assert.equal(await startsWithFirst(), true);
  });
}

test("an error every key would get stops at once; when every key fails, each failure is named by its slot", async (t) => {
  const { ask } = setup(t);
  const blocked = await ask([failure(400, { code: "safety", message: "Request blocked." })]);
  assert.deepEqual([blocked.result.stopReason, blocked.keys.length], ["error", 1]);
  assert.match(blocked.error, /^Gemini Decisions \(google-api-1\): HTTP 400 \(safety\): Request blocked\.$/);
  const down = await ask([{ status: 503, body: "upstream unavailable" }, new Error("socket hang up")]);
  assert.match(
    down.error,
    /failed with all 2 keys: google-api-2: HTTP 503: upstream unavailable; google-api-1: socket hang up/,
  );
});

test("a stored key no request can carry is passed over, and the message does not quote it", async (t) => {
  const { ask } = setup(t, { "google-api-1": apiKey("two-keys\npasted-at-once"), "google-api-2": apiKey("k2") });
  assert.deepEqual((await ask([{}])).keys, ["k2"]);
  const alone = await setup(t, { "google-api-1": apiKey("two-keys\npasted-at-once") }).ask([{}]);
  assert.match(alone.error, /google-api-1: the stored key holds characters no key has/);
  assert.doesNotMatch(alone.error, /two-keys|pasted/);
});

/** A request that ends only when it is cancelled. */
const hang = ({ signal }) =>
  new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)));

test("a key that does not answer in time yields to the next", async (t) => {
  const { result, keys } = await setup(t).ask([hang, {}], { timeoutMs: 25 });
  assert.deepEqual([result.stopReason, keys], ["stop", ["k1", "k2"]]);
});

test("a request the caller cancels goes to no other key, and rests none", async (t) => {
  const { ask } = setup(t);
  const before = await ask([{}], { signal: AbortSignal.abort() });
  assert.deepEqual([before.result.stopReason, before.error, before.keys], ["aborted", "Request aborted", []]);
  const controller = new AbortController();
  const cancelWhileWaiting = (init) => {
    const reply = hang(init);
    controller.abort();
    return reply;
  };
  const { result, keys } = await ask([cancelWhileWaiting], { signal: controller.signal });
  assert.deepEqual([result.stopReason, keys.length], ["aborted", 1]);
  const next = [(await ask([{}])).keys[0], (await ask([{}])).keys[0]];
  assert.deepEqual(next.toSorted(), ["k1", "k2"]);
});

test("a redirect carries neither the question nor a key to another site", async (t) => {
  const { provider, model } = setup(t);
  const elsewhere = await decisionsServer(t);
  const gateway = await decisionsServer(t, () => ({ status: 307, headers: { location: elsewhere.baseUrl } }));
  const result = await provider.classify({ ...model, baseUrl: `${gateway.baseUrl}/` }, CONTEXT);
  assert.deepEqual([gateway.requests.length, elsewhere.requests.length], [1, 0]);
  assert.equal(gateway.requests[0].path, "/v1beta/decisions");
  assert.match(result.errorMessage, /refused a redirect/);
});

test("the caller may change the payload and headers and watch responses, but cannot replace the pool's key", async (t) => {
  const { ask } = setup(t);
  const seen = [];
  const { result, calls } = await ask([{ headers: { "x-request-id": "abc" } }], {
    headers: { "X-Goog-Api-Key": "caller", "X-Extra": "1", "Content-Type": null },
    onPayload: (payload) => ({ ...payload, note: "added" }),
    onResponse: (response) => {
      seen.push(response);
      throw new Error("the caller's own problem");
    },
  });
  assert.equal(result.stopReason, "stop", result.errorMessage);
  const [{ body, key, headers }] = calls;
  assert.deepEqual([body.note, key, headers.get("x-extra"), headers.has("content-type")], ["added", "k1", "1", false]);
  assert.deepEqual([seen[0].status, seen[0].headers["x-request-id"]], [200, "abc"]);
});

test("without a stored key the one from the environment serves; without any the answer says where to add one", async (t) => {
  const { ask } = setup(t, {});
  assert.deepEqual((await ask([{}], { apiKey: "from-env" })).keys, ["from-env"]);
  assert.match((await ask([{}])).error, /sign in to Google with an API key through \/login/);
});

test("a reply that is no JSON or holds no answers is an error", async (t) => {
  const { ask } = setup(t);
  assert.match((await ask([{ body: "<html>" }])).error, /returned invalid JSON/);
  assert.match((await ask([{ body: { usage: REPLY.usage } }])).error, /returned no answers/);
  assert.match((await ask([{ body: { answers: {} } }])).error, /did not answer ok/);
});

test("classifier diagnostics cannot display a key echoed by a gateway or transport", async (t) => {
  const key = "synthetic-gemini-private-value";
  const { ask } = setup(t, { "google-api-1": apiKey(key) });
  for (const response of [
    failure(400, { message: "rejected " + key + "\u202e", status: key }),
    { status: 503, body: "x".repeat(291) + key },
    new Error("connection failed for " + key),
  ]) {
    const { error } = await ask([response]);
    assert.doesNotMatch(error, /synthetic|\u202e/);
    assert.match(error, /google-api-1/);
  }
});
test("invalid caller headers neither echo their values nor replace the chosen key", async (t) => {
  const { ask } = setup(t);
  const bad = "synthetic\nprivate";
  const ignored = await ask([{}], { headers: { "X-Goog-Api-Key": bad } });
  assert.deepEqual(ignored.keys, ["k1"]);
  const other = await ask([{}], { headers: { "x-private": bad } });
  assert.equal(other.result.stopReason, "error");
  assert.doesNotMatch(other.error, /synthetic|private/);
});
test("cancellation during response handling never returns a successful classification", async (t) => {
  const controller = new AbortController();
  const { result, keys } = await setup(t).ask([{}], {
    signal: controller.signal,
    onResponse: () => controller.abort(),
  });
  assert.equal(result.stopReason, "aborted");
  assert.equal(keys.length, 1);
});
test("a null replacement payload is forwarded and an empty URL still uses the provider endpoint", async (t) => {
  const { provider, model } = setup(t);
  const { fetch, calls } = scriptedFetch({});
  await provider.classify({ ...model, baseUrl: "" }, CONTEXT, { fetch, onPayload: () => null });
  assert.equal(calls[0].body, null);
  assert.equal(calls[0].url, model.baseUrl + "/decisions");
});
