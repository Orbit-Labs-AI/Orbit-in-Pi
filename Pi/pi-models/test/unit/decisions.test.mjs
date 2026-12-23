import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { setEnv, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { KeyPool } from "../../src/decisions/key-pool.ts";
import { Questionnaire } from "../../src/decisions/questionnaire.ts";
import { AuthFile } from "../../src/host/auth-file.ts";
import { apiKey, oauth } from "../support/accounts.mjs";
import { QUESTIONS, REPLY } from "../support/decisions.mjs";

/** A pool over an auth.json, with a clock the test sets. */
function setup(t, slots, patterns = ["google-api-*"]) {
  const agentDir = tempDir(t);
  const clock = { now: 1_000 };
  const store = (content) => writeFiles(agentDir, { "auth.json": content });
  store(slots);
  const names = { own: "google-decisions", fallback: "google", patterns: () => patterns };
  const pool = new KeyPool(new AuthFile(agentDir), names, () => clock.now);
  return { pool, clock, store, file: join(agentDir, "auth.json"), keys: () => pool.keys.map(({ key }) => key) };
}
const slotsOf = (slots) => slots.map(({ id }) => id);

test("the pool holds each API key of the matching slots once, by number, and Pi's Google key when there is none", (t) => {
  const google = { google: apiKey("kg"), "anthropic-api-1": apiKey("ka") };
  const patterns = ["google-api-*"];
  const { pool, store } = setup(
    t,
    {
      ...google,
      "google-api-10": apiKey("k10"),
      "google-api-2": apiKey(" k2 "),
      "google-api-1": apiKey("k1"),
      "google-api-3": apiKey("k1"),
      "google-api-4": oauth("a"),
      "google-api-5": apiKey("  "),
      "google-decisions": apiKey("kd"),
    },
    patterns,
  );
  assert.deepEqual(pool.keys, [
    { id: "google-api-1", key: "k1" },
    { id: "google-api-2", key: "k2" },
    { id: "google-api-10", key: "k10" },
    { id: "google-decisions", key: "kd" },
  ]);
  patterns[0] = "nothing-*";
  assert.deepEqual(slotsOf(pool.keys), ["google-decisions"], "the provider's own slot always counts");
  store(google);
  assert.deepEqual(pool.keys, [{ id: "google", key: "kg" }], "a key added or removed in /login counts at once");
  store("{ half written");
  assert.deepEqual(pool.keys, [{ id: "google", key: "kg" }]);
});

test("a key's variables come from its own slot, then from the environment; without one of them it is no key", (t) => {
  setEnv(t, { GEMINI_TEST: "ambient", GEMINI_EMPTY: "", GEMINI_MISSING: undefined });
  const { keys } = setup(t, {
    "google-api-1": apiKey("$GEMINI_TEST"),
    "google-api-2": { ...apiKey("${GEMINI_TEST}-x"), env: { GEMINI_TEST: "own" } },
    "google-api-3": { ...apiKey("$GEMINI_TEST-y"), env: { GEMINI_TEST: "" } },
    "google-api-4": apiKey("prefix-$GEMINI_EMPTY"),
    "google-api-5": apiKey("$GEMINI_MISSING"),
    "google-api-6": apiKey("pa$$wo$!rd"),
  });
  assert.deepEqual(keys(), ["ambient", "own-x", "ambient-y", "pa$wo!rd"]);
});

test("each request starts with the next key, and keys that rest come last, the one ready soonest first", (t) => {
  const { pool, clock, store } = setup(t, {
    "google-api-1": apiKey("k1"),
    "google-api-2": apiKey("k2"),
    "google-api-3": apiKey("k3"),
  });
  const [first, second, third] = pool.keys;
  const turn = () => pool.inTurn().map(({ key }) => key);
  assert.deepEqual(
    [turn(), turn()],
    [
      ["k1", "k2", "k3"],
      ["k2", "k3", "k1"],
    ],
  );
  pool.rest(third, 60_000);
  pool.rest(first, 15_000);
  assert.deepEqual(turn(), ["k2", "k1", "k3"]);
  clock.now += 20_000;
  assert.deepEqual(turn(), ["k1", "k2", "k3"], "the first one is ready again");
  pool.recover(third);
  pool.rest(second, 60_000);
  assert.deepEqual(turn(), ["k3", "k1", "k2"]);
  store({ "google-api-2": apiKey("new"), "google-api-3": apiKey("k3") });
  const starts = [turn(), turn()].map(([start]) => start).sort();
  assert.deepEqual(starts, ["k3", "new"], "a key put in place of a rejected one does not rest");
});

test("a slot that holds a command gives the key Pi got from that command, and the command itself is never a key", async (t) => {
  const { pool, store } = setup(t, {
    "google-api-1": apiKey("!op read op://vault/gemini"),
    "google-api-2": apiKey("k2"),
    "google-decisions": apiKey("!own"),
  });
  assert.deepEqual([pool.keys, pool.hasCommands], [[{ id: "google-api-2", key: "k2" }], true]);
  const asked = [];
  const resolve = async (slot) => (asked.push(slot), "resolved");
  await pool.resolveCommands(resolve);
  assert.deepEqual(asked, ["google-api-1"], "Pi hands over the provider's own key itself");
  assert.deepEqual(slotsOf(pool.keys), ["google-api-1", "google-api-2"]);
  await pool.resolveCommands(resolve, "own-key");
  await pool.resolveCommands(resolve);
  assert.deepEqual(
    pool.keys.map(({ key }) => key),
    ["resolved", "k2", "own-key"],
    "a resolve without the own key keeps the one there is",
  );
  store({ "google-api-1": apiKey("!op read op://vault/another") });
  assert.deepEqual(pool.keys, [], "another command has another key");
  await pool.resolveCommands(() => Promise.reject(new Error("the keychain is locked")));
  assert.deepEqual(pool.keys, []);
});

test("questions travel under ids the API accepts, and the answers come back under Pi's", () => {
  const { ok, tone } = QUESTIONS;
  const questionnaire = new Questionnaire({ ...QUESTIONS, "kind of": tone, q1_kind_of: tone, ["__proto__"]: ok });
  const { wire } = questionnaire;
  assert.deepEqual(Object.keys(wire), ["ok", "q1_kind_of_2", "tone", "q3_kind_of", "q1_kind_of", "__proto__"]);
  assert.deepEqual(wire.ok, {
    type: "noul",
    instructions: ok.instructions,
    criteria: { true_description: "Success" },
  });
  assert.deepEqual(wire.tone, { type: "score", instructions: tone.instructions, criteria: tone.criteria });
  const long = `${"x".repeat(80)}!`;
  const names = Object.keys(new Questionnaire({ [long]: ok, [`${long}!`]: ok }).wire);
  assert.ok(new Set(names).size === 2 && names.every((name) => /^[A-Za-z0-9_-]{1,64}$/.test(name)));
  const answers = questionnaire.read({
    ok: REPLY.answers.ok,
    q1_kind_of_2: REPLY.answers.q1_kind_of,
    tone: REPLY.answers.tone,
    q3_kind_of: REPLY.answers.tone,
    q1_kind_of: REPLY.answers.tone,
    ["__proto__"]: REPLY.answers.ok,
  });
  assert.deepEqual(Object.keys(answers), ["ok", "kind/of", "tone", "kind of", "q1_kind_of", "__proto__"]);
  assert.deepEqual(answers.ok, { type: "bool", probability: 0.95 });
  assert.deepEqual(answers.tone, { type: "score", score: 1.9, confidence: 0.9 });
  assert.deepEqual(answers["kind/of"], {
    type: "choice",
    choice: "ci",
    probabilities: { ci: 0.99, chat: 0.01 },
    confidence: 0.99,
  });
});

test("an answer that does not fit its question is an error that names the question, never a guess", () => {
  const read = (id, answer) =>
    new Questionnaire({ [id]: QUESTIONS[id] }).read(answer === undefined ? {} : { [id]: answer });
  for (const [id, answer, message] of [
    ["ok", undefined, /did not answer ok/],
    ["ok", { type: "score", score: 1 }, /did not return a yes\/no answer for ok/],
    ["tone", { type: "noul", noul: 1 }, /did not return a score for tone/],
    ["tone", { type: "score", score: "high", confidence: 1 }, /invalid answer for tone: its score is no number/],
    ["ok", { type: "noul", noul: null }, /invalid answer for ok/],
  ])
    assert.throws(() => read(id, answer), message);
});

test("a command reconfigured under the same name cannot keep an old resolved value", async (t) => {
  const slot = (env) => ({ "google-api-1": { ...apiKey("!lookup"), env: { ACCOUNT: env } } });
  const { pool, store, keys } = setup(t, slot("one"));
  await pool.resolveCommands(async () => "first");
  store(slot("second"));
  assert.deepEqual(keys(), []);
  await pool.resolveCommands(async () => "second");
  assert.deepEqual(keys(), ["second"]);
  store({});
  assert.deepEqual(keys(), []);
  store(slot("second"));
  assert.deepEqual(keys(), []);
});
test("a late command resolution cannot undo a newer lookup", async (t) => {
  const { pool, keys } = setup(t, { "google-api-1": apiKey("!one") });
  const late = Promise.withResolvers();
  const older = pool.resolveCommands(() => late.promise);
  await pool.resolveCommands(async () => "new");
  late.resolve("old");
  await older;
  assert.deepEqual(keys(), ["new"]);
});

test("a stale registry that throws before returning a promise still withdraws its old key", async (t) => {
  const { pool, keys } = setup(t, { "google-api-1": apiKey("!one") });
  await pool.resolveCommands(async () => "old");
  await pool.resolveCommands(() => {
    throw Error("registry closed");
  });
  assert.deepEqual(keys(), []);
});
