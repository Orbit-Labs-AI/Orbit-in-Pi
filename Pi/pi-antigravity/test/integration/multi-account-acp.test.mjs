import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { says } from "../support/agy.mjs";
import { ACCOUNT, PiWithAgy } from "../support/pi.mjs";
import { user } from "../support/transcript.mjs";

const WORK = "antigravity-2";
const accounts = [ACCOUNT, WORK];
const model = "gemini-4-neon";

test("simultaneous strict and orchestration requests keep four processes in the right account homes", async (t) => {
  const pi = await PiWithAgy.start(t, { accounts, model: "other/other-model" });
  const { modelRuntime } = pi.session;
  const run = async (account, prompt) => {
    const target = modelRuntime.getModel(account, model);
    const request = { systemPrompt: "Pi prompt.", messages: [user(prompt)] };
    const reply = await modelRuntime.completeSimple(target, request, { sessionId: account + prompt });
    assert.equal(reply.stopReason, "stop", reply.errorMessage);
    assert.equal(reply.provider, account);
  };
  await Promise.all(accounts.flatMap((id) => [run(id, "strict"), run(id, "/goal check")]));
  assert.equal(new Set(pi.agy.processes.map(({ pid }) => pid)).size, 4);
  for (const id of accounts) {
    const own = pi.agy.processes.filter(({ home }) => home === pi.accountHome(id));
    assert.deepEqual(own.map(({ profile }) => profile).sort(), ["orchestration", "strict"]);
  }
});

test("switching accounts and back resumes each conversation with only the history it missed and its own bill", async (t) => {
  const prompts = ["First", "Second", "Third"].map((reply, index) => ({
    updates: [says(reply)],
    tokens: { input: (index + 1) * 100 },
  }));
  const pi = await PiWithAgy.start(t, { accounts, scenario: { prompts } });
  await pi.ask("personal question");
  await pi.use(WORK + "/" + model);
  await pi.ask("work question");
  await pi.use(ACCOUNT + "/" + model);
  await pi.ask("personal follow-up");
  const [first, second, third] = pi.agy.requests("session/prompt");
  assert.notEqual(first.sessionId, second.sessionId);
  assert.equal(third.sessionId, first.sessionId);
  assert.equal(pi.binding(ACCOUNT).strictSessionId, first.sessionId);
  assert.equal(pi.binding(WORK).strictSessionId, second.sessionId);
  assert.match(pi.agy.prompts[1], /personal question[^]*First[^]*work question$/);
  assert.match(pi.agy.prompts[2], /work question[^]*Second[^]*personal follow-up$/);
  assert.doesNotMatch(pi.agy.prompts[2], /personal question/);
  assert.deepEqual(
    pi.replies.map(({ antigravity, usage }) => [antigravity.accountId, usage.input]),
    [
      [ACCOUNT, 100],
      [WORK, 200],
      [ACCOUNT, 300],
    ],
  );
});

test("account commands show each sign-in by label and keep shared files when purging an unused account", async (t) => {
  const pi = await PiWithAgy.start(t, { accounts, answers: { confirm: () => true } });
  writeFiles(pi.home, { ".gemini/GEMINI.md": "shared instructions" });
  const runtime = pi.session.modelRuntime;
  for (const [id, label] of [
    [ACCOUNT, "Personal"],
    [WORK, "Work"],
  ]) {
    await pi.ask("/agy accounts rename " + id + " " + label);
    await runtime.login(id, "oauth", {
      signal: AbortSignal.timeout(10_000),
      notify() {},
      prompt: async () => label + "@example.com",
    });
  }
  await pi.ask("/agy login " + ACCOUNT);
  await pi.ask("/agy logout " + WORK);
  await pi.ask("/agy accounts");
  assert.match(pi.ui.text, /Sign in to antigravity-1 with \/login: .*Personal/);
  assert.match(pi.ui.text, /Sign out of antigravity-2 with \/logout .*Work/);
  assert.match(pi.ui.text, /antigravity-1 · Personal\n +sign-in +signed in \(Personal@example.com\)/i);
  assert.match(pi.ui.text, /antigravity-2 · Work\n +sign-in +signed in \(Work@example.com\)/i);
  await pi.ask("/agy accounts remove " + WORK + " --purge");
  assert.match(pi.ui.text, /Its sign-in stays in Pi until \/logout removes it/);
  await until(() => !runtime.getProvider(WORK), "the unused provider to leave Pi");
  assert.equal(pi.session.model.provider, ACCOUNT);
  assert.equal(existsSync(pi.accountHome(WORK)), false);
  assert.equal(readFileSync(join(pi.home, ".gemini/GEMINI.md"), "utf8"), "shared instructions");
  await pi.close();
});

test("removing the active account keeps a custom home and moves the model to a remaining account", async (t) => {
  const home = writeFiles(tempDir(t), { "keep.txt": "mine" });
  const pi = await PiWithAgy.start(t, {
    accounts,
    model: WORK + "/" + model,
    answers: { confirm: () => true },
    settings: { accounts: { list: [{ id: ACCOUNT }, { id: WORK, home }] } },
  });
  await pi.ask("/agy accounts remove " + WORK + " --purge");
  assert.match(pi.ui.text, /Its custom home .* is kept/);
  await until(() => !pi.session.modelRuntime.getProvider(WORK), "the removed provider to leave Pi");
  assert.deepEqual([pi.session.model.provider, pi.session.model.id], [ACCOUNT, model]);
  assert.equal(readFileSync(join(home, "keep.txt"), "utf8"), "mine");
  await pi.close();
});
