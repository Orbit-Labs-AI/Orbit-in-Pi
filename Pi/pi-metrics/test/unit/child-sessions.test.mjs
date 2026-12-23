import assert from "node:assert/strict";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { ChildSessions } from "../../src/agents/child-sessions.ts";
import { catalogOf, close, entry, replyEntry, tokens } from "../support/pricing.mjs";

const NEON = { input: 3, output: 15, cacheRead: 0.15, cacheWrite: 0 };
const NEON_PRICES = catalogOf({ "google/gemini-4-neon": NEON });

const lines = (...records) => records.map((record) => `${JSON.stringify(record)}\n`).join("");
const header = (id, parentSession) =>
  entry({ type: "session", version: 3, id, cwd: "/", ...(parentSession ? { parentSession } : {}) });
const answered = (usage, fields = {}, message = {}) =>
  replyEntry(
    { provider: "antigravity", api: "agy-bridge", model: "gemini-4-neon", usage: tokens(usage), ...message },
    fields,
  );

/** The sessions of agents whose tool named these files. */
function following(files, { catalog = NEON_PRICES, sessionFile } = {}) {
  const sessions = new ChildSessions(catalog, sessionFile);
  for (const [at, file] of files.entries())
    sessions.link({
      sessionFile: file,
      mode: "subagent",
      label: `agent-${at}`,
      toolCallId: `call-${at}`,
      parentAgentId: null,
      nativeIncluded: false,
    });
  return sessions;
}

test("the session of an agent is read on from where the last look ended, and counted like this session", async (t) => {
  const file = join(tempDir(t), "child.jsonl");
  const chosen = entry({ type: "model_change", id: "chosen", provider: "antigravity", modelId: "gemini-4-neon" });
  const estimate = answered({ input: 2000, output: 300 }, { id: "a" }, { stopReason: "toolUse" });
  estimate.message.usage.totalTokens = 50_000;
  const reply = answered({ input: 1000, output: 200, cacheRead: 9000 }, { id: "b", parentId: "a" });
  writeFileSync(file, lines(header("child", "/elsewhere/parent.jsonl"), chosen, estimate, reply));
  const sessions = following([file]);
  assert.equal(await sessions.read(), true);
  assert.equal(await sessions.read(), false, "nothing was added");
  const [agent] = sessions.agents;
  const cost = (1000 * 3 + 200 * 15 + 9000 * 0.15) / 1e6;
  assert.deepEqual(
    [agent.sessionId, agent.parentSession, agent.status, agent.requests, agent.tokens.input, agent.tokens.cacheRead],
    ["child", "/elsewhere/parent.jsonl", "complete", 2, 1000, 9000],
    "an estimate is a request, and no usage",
  );
  close(agent.tokens.cost, cost);

  // A summary on another branch, whose model is a free one. The first piece ends inside a character.
  const local = entry({ type: "model_change", id: "local", parentId: "chosen", provider: "home", modelId: "qwen" });
  const summary = entry({
    type: "compaction",
    parentId: "local",
    summary: "中文摘要",
    usage: tokens({ input: 500, output: 100 }),
  });
  const added = Buffer.from(lines(local, summary));
  const cut = added.indexOf(Buffer.from("中文")) + 1;
  appendFileSync(file, added.subarray(0, cut));
  assert.equal(await sessions.read(), true);
  appendFileSync(file, added.subarray(cut));
  assert.equal(await sessions.read(), true);
  assert.deepEqual([agent.tokens.input, agent.tokens.output, agent.provider], [1500, 300, "home"]);
  close(agent.tokens.cost, cost);

  writeFileSync(file, lines(header("child"), answered({ input: 7 })));
  assert.equal(await sessions.read(), true);
  assert.deepEqual([agent.requests, agent.tokens.input], [1, 7], "written anew, it is read from its start");
});

test("only sessions beside this one's file are followed, and none that names another parent", async (t) => {
  const root = tempDir(t);
  const at = (path) => join(root, path);
  writeFiles(root, {
    "here/current.jsonl": "",
    "here/child.jsonl": lines(header("child", at("here/current.jsonl")), answered({ input: 1 })),
    "here/nameless.jsonl": lines(header("nameless"), answered({ input: 1 })),
    "here/stranger.jsonl": lines(header("stranger", at("here/other.jsonl")), answered({ input: 1 })),
    "here/secret.txt": lines(header("secret"), answered({ input: 1 })),
    "here/data.jsonl": lines(answered({ input: 1 })),
    "there/foreign.jsonl": lines(header("foreign"), answered({ input: 1 })),
  });
  const named = ["child.jsonl", "nameless.jsonl", "stranger.jsonl", "secret.txt", "data.jsonl"];
  const files = [...named.map((name) => at(`here/${name}`)), at("there/foreign.jsonl"), "relative.jsonl"];
  const sessions = following(files, { sessionFile: at("here/current.jsonl") });
  assert.equal(sessions.size, 4, "neither another folder, nor another kind of file, nor a relative path");
  await sessions.read();
  assert.deepEqual(
    sessions.agents.map(({ sessionId }) => sessionId),
    ["child", "nameless"],
  );
  assert.equal(await sessions.read(), false);
});

test("a file that is long is read in steps, and a line too long to keep costs only itself", async (t) => {
  const file = join(tempDir(t), "child.jsonl");
  writeFileSync(file, lines(header("child"), { type: "custom", data: "x".repeat(17 * 1024 * 1024) }));
  appendFileSync(file, `not json\n${lines({ type: "message" }, answered({ input: 10 }))}`);
  const sessions = following([file]);
  let reads = 1;
  while ((await sessions.read()) || sessions.agents[0].tokens.input === 0) assert.ok(++reads < 10);
  assert.ok(reads > 4, `${reads} reads`);
  assert.deepEqual([sessions.agents[0].sessionId, sessions.agents[0].tokens.input], ["child", 10]);
});

test("a later report of an agent can tell how it works and that Pi counted it", (t) => {
  const file = join(tempDir(t), "child.jsonl");
  const sessions = following([file]);
  const { version } = sessions;
  const again = { sessionFile: file, mode: "swarm", parentAgentId: "lead", nativeIncluded: true };
  sessions.link(again);
  sessions.link(again);
  assert.equal(sessions.version, version + 1);
  const [{ mode, parentAgentId, nativeIncluded, label }] = sessions.agents;
  assert.deepEqual([mode, parentAgentId, nativeIncluded, label], ["swarm", "lead", true, "agent-0"]);
});
