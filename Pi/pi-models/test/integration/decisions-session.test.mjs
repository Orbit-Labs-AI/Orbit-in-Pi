import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { setEnv, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { fillTemplate } from "../../src/host/key-template.ts";
import { apiKey } from "../support/accounts.mjs";
import { CONTEXT, scriptedFetch } from "../support/decisions.mjs";
import { startSession } from "../support/session.mjs";

const MODEL = ["classifier", "google-decisions", "gemini-decision-1"];

/** Google's answers to the requests Pi makes itself, through the global fetch. */
function google(t, ...script) {
  setEnv(t, { GEMINI_API_KEY: undefined });
  const { fetch, calls } = scriptedFetch(...(script.length ? script : [{}]));
  t.mock.method(globalThis, "fetch", fetch);
  return () => calls.map(({ key }) => key);
}

test("Pi lists Gemini Decision 1 as a decision model only, and its requests take turns with the keys", async (t) => {
  const pi = await startSession(t, { "auth.json": { "google-api-1": apiKey("k1"), "google-api-2": apiKey("k2") } });
  const keys = google(t);
  const model = pi.runtime.getModelOfType(...MODEL);
  assert.equal(pi.runtime.getModel("google-decisions", "gemini-decision-1"), undefined, "never in /model");
  for (let request = 0; request < 3; request++) {
    const result = await pi.runtime.classify(model, CONTEXT);
    assert.equal(result.stopReason, "stop", result.errorMessage);
    assert.deepEqual(result.answers.ok, { type: "bool", probability: 0.95 });
  }
  assert.deepEqual(keys(), ["k1", "k2", "k1"]);
});

test("a command as the only key makes the model available before its first request, and a new command counts at once", async (t) => {
  const pi = await startSession(t, { "auth.json": { "google-decisions": apiKey("!printf own") } });
  const keys = google(t);
  const available = async () => (await pi.runtime.getAvailableOfType("classifier", "google-decisions")).length;
  const classify = () => pi.runtime.classify(pi.runtime.getModelOfType(...MODEL), CONTEXT);
  assert.equal(await available(), 1);
  await classify();
  for (const key of ["second", "third"]) {
    pi.write({ "auth.json": { google: apiKey(`!printf ${key}`) } });
    assert.equal(await available(), 1);
    assert.equal((await classify()).stopReason, "stop");
  }
  assert.deepEqual(keys(), ["own", "second", "third"]);
});

test("decisions.enabled off registers nothing and runs no command of the user's", async (t) => {
  const ran = join(tempDir(t), "ran");
  const slot = { "google-api-1": apiKey(`!touch ${ran}`) };
  const config = { "pi-models/config.json": { decisions: { enabled: false } } };
  const off = await startSession(t, { "auth.json": slot, ...config });
  assert.equal(off.runtime.getModelOfType(...MODEL), undefined);
  assert.equal(existsSync(ran), false);
});

test("a standalone google-decisions.ts keeps the provider to itself, and the start says how to change that", async (t) => {
  const files = { "extensions/google-decisions.ts": "export default function () {}\n" };
  const pi = await startSession(t, files, { mode: "tui" });
  assert.equal(pi.runtime.getModelOfType(...MODEL), undefined);
  assert.match(
    pi.notices[0].message,
    /google-decisions\.ts registers Gemini Decision 1 itself: delete it and run \/reload/,
  );
  assert.ok(existsSync(pi.file("extensions/google-decisions.ts")));
});

test("a stored key is filled in exactly as Pi fills it in", async (t) => {
  const variables = { KEY_A: "alpha", KEY_B: "b$b", KEY_EMPTY: "", KEY_UNSET: undefined };
  setEnv(t, variables);
  const agentDir = tempDir(t);
  const pieces = [
    "$",
    "$$",
    "$!",
    "$KEY_A",
    "${KEY_B}",
    "$KEY_EMPTY",
    "${KEY_UNSET}",
    "${",
    "}",
    "${}",
    "${1x}",
    "$5",
    "a-b",
    " ",
  ];
  let state = 20261223;
  const pick = () => {
    state = (Math.imul(state, 48271) >>> 0) % 0x7fffffff;
    return pieces[state % pieces.length];
  };
  const templates = Array.from({ length: 150 }, (_, index) => Array.from({ length: 1 + (index % 5) }, pick).join(""));
  let filledIn = 0;
  for (const template of new Set([...pieces, ...templates])) {
    assert.ok(!template.startsWith("!"), "Pi would run it");
    writeFiles(agentDir, { "auth.json": { deepseek: { ...apiKey(template), env: { KEY_A: "own" } } } });
    const runtime = await ModelRuntime.create({
      authPath: join(agentDir, "auth.json"),
      modelsPath: null,
      refreshOnCreate: false,
    });
    const pis = await runtime.getAuth("deepseek").catch(() => undefined);
    const ours = fillTemplate(template, (name) => (name === "KEY_A" ? "own" : variables[name]));
    assert.equal(ours || undefined, pis?.auth.apiKey || undefined, JSON.stringify(template));
    filledIn += Number(Boolean(ours));
  }
  assert.ok(filledIn > 40, "enough of them resolve");
});
