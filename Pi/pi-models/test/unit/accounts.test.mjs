import assert from "node:assert/strict";
import test from "node:test";
import {
  baseOf,
  channelRanks,
  companyOf,
  idParts,
  KINDS,
  orderChannels,
  parseAccounts,
} from "../../src/accounts/channel.ts";
import { nextChannels, unsavedChannels } from "../../src/accounts/offers.ts";
import { parseStandalone } from "../../src/accounts/takeover.ts";
import { CHANNELS, ORDERED, STANDALONE } from "../support/accounts.mjs";

const [SUB, API] = KINDS;
const signedIn = (...entries) => new Map(entries.map((entry) => (Array.isArray(entry) ? entry : [entry, "oauth"])));
const ids = (channels) => channels.map(({ id }) => id);

/** Built-in providers by their ways to sign in: `{ deepseek: "key", anthropic: "oauth key" }`. */
const builtins = (kinds) =>
  new Map(
    Object.entries(kinds).map(([id, ways]) => [
      id,
      { id, auth: { ...(ways.includes("oauth") && { oauth: {} }), ...(ways.includes("key") && { apiKey: {} }) } },
    ]),
  );
const BUILTINS = builtins({
  anthropic: "oauth key",
  openai: "oauth key",
  "openai-codex": "oauth",
  google: "key",
  "google-ai-ultra": "oauth",
  "kimi-coding": "oauth key",
  deepseek: "key",
  "minimax-cn": "key",
  radius: "oauth",
});

test("accounts parse strictly: a unique id, a base provider and a way to sign in; the rest is named", () => {
  const { accounts, warnings } = parseAccounts({
    channels: [
      { id: "x", base: "anthropic", auth: "oauth" },
      { id: " kimi-sub-1 ", base: "kimi-coding", auth: "oauth" },
      { id: "kimi-sub-1", base: "kimi-coding", auth: "oauth" },
      { id: "bad id", base: "openai", auth: "api_key" },
      { id: "a-api-1", base: "x", auth: "token" },
      "text",
    ],
    labels: { "minimax-cn": " MiniMax API (CN) ", empty: " ", number: 7 },
  });
  assert.deepEqual(accounts, {
    channels: [{ id: "kimi-sub-1", base: "kimi-coding", auth: "oauth", account: "kimi-sub-1" }],
    labels: { "minimax-cn": "MiniMax API (CN)" },
  });
  assert.equal(warnings.length, 5);
  assert.match(warnings[0], /^Skipped account channel "x": it needs a unique id/);
  for (const nothing of [undefined, null, [], "text"])
    assert.deepEqual(parseAccounts(nothing), { accounts: { channels: [], labels: {} }, warnings: [] });
});

test("the standalone model-accounts.ts gives its accounts and /login names", () => {
  const { channels, labels } = parseStandalone(STANDALONE);
  assert.deepEqual(ids(channels), ["anthropic-sub-1", "google-api-2"]);
  assert.deepEqual(labels, { "minimax-cn": "MiniMax API (CN)", minimax: "MiniMax API (global)" });
  assert.deepEqual(parseStandalone("export default () => {}").channels, []);
});

test("an id names its company, its way to sign in and its number, and leads to the base provider and back", () => {
  assert.deepEqual(idParts("anthropic-sub-12"), { company: "anthropic", kind: SUB, number: 12 });
  assert.deepEqual(idParts("zai-coding-cn-api-3"), { company: "zai-coding-cn", kind: API, number: 3 });
  assert.deepEqual(idParts("work-claude"), { company: "work-claude", number: 0 });
  for (const [company, kind, base] of [
    ["openai", SUB, "openai-codex"],
    ["openai", API, "openai"],
    ["openai-chatgpt", SUB, "openai"],
    ["google", SUB, "google-ai-ultra"],
    ["google", API, "google"],
    ["kimi", SUB, "kimi-coding"],
    ["deepseek", API, "deepseek"],
  ])
    assert.deepEqual([baseOf(company, kind), companyOf(base, kind)], [base, company]);
});

test("a company's accounts stand together, subscriptions first, by number, and rank in that order", () => {
  assert.deepEqual(ids(orderChannels(CHANNELS)), ORDERED);
  const ranks = (channels, ...builtin) => {
    const found = channelRanks(channels, (base) => builtin.includes(base));
    return channels.map(({ id }) => found.get(id));
  };
  assert.deepEqual(ranks(orderChannels(CHANNELS)), [0, 1, 2, 3, 0, 1, 0, 1, 0, 1]);
  const ultra = [2, 3].map((number) => ({ id: `google-sub-${number}`, base: "google-ai-ultra", auth: "oauth" }));
  assert.deepEqual(ranks(ultra), [0, 1]);
  assert.deepEqual(ranks(ultra, "google-ai-ultra"), [1, 2], "a signed-in built-in provider is account 1");
});

test("a provider whose accounts are all signed in offers the next one, and none while one of them waits", () => {
  const next = (channels, ...signIns) => nextChannels({ channels, labels: {} }, signedIn(...signIns), BUILTINS);
  assert.deepEqual(
    next(
      CHANNELS,
      "anthropic",
      "anthropic-sub-1",
      "anthropic-sub-2",
      ["minimax-cn", "api_key"],
      ["deepseek", "api_key"],
    ),
    [
      { id: "anthropic-sub-4", base: "anthropic", auth: "oauth", account: "account 4" },
      { id: "minimax-cn-api-2", base: "minimax-cn", auth: "api_key", account: "API key 2" },
      { id: "deepseek-api-2", base: "deepseek", auth: "api_key", account: "API key 2" },
    ],
    "the built-in one is account 1",
  );
  assert.deepEqual(next(CHANNELS, "anthropic", "anthropic-sub-1"), [], "anthropic-sub-2 waits for its sign-in");
  assert.deepEqual(next(CHANNELS, "anthropic-sub-1", "anthropic-sub-2"), [], "the built-in one waits");
  assert.deepEqual(next([], "radius"), [], "Radius has one account for each gateway");
});

test("the next account's number is free: after a gap, and past a slot that holds another kind of sign-in", () => {
  const third = { id: "anthropic-sub-3", base: "anthropic", auth: "oauth", account: "account 3" };
  const [gap] = nextChannels({ channels: [third] }, signedIn("anthropic", "anthropic-sub-3"), BUILTINS);
  assert.deepEqual([gap.id, gap.account], ["anthropic-sub-4", "account 4"], "not a second account 3");
  const [past] = nextChannels({ channels: [] }, signedIn(["deepseek", "api_key"], "deepseek-api-2"), BUILTINS);
  assert.equal(past.id, "deepseek-api-3");
});

test("a sign-in in a slot named like an account becomes that account; other slots stay what they are", () => {
  const signIns = signedIn(
    "google-sub-2",
    ["deepseek-api-3", "api_key"],
    "openai-chatgpt-sub-2",
    "anthropic-sub-1",
    ["google-decisions", "api_key"],
    "openai-api-2",
    "antigravity-2",
    "radius-sub-2",
    "anthropic",
  );
  assert.deepEqual(unsavedChannels({ channels: CHANNELS }, signIns, BUILTINS), [
    { id: "google-sub-2", base: "google-ai-ultra", auth: "oauth", account: "account 2" },
    { id: "deepseek-api-3", base: "deepseek", auth: "api_key", account: "API key 3" },
    { id: "openai-chatgpt-sub-2", base: "openai", auth: "oauth", account: "account 2" },
  ]);
  assert.deepEqual(unsavedChannels({ channels: [] }, signedIn("google-sub-2"), builtins({ google: "key" })), []);
});
