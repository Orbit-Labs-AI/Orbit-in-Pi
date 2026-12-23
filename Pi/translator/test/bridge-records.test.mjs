import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runBridge } from "../claude-code/bridge.mjs";
import { THINKING_LEVELS, validateConfig } from "../shared/core.mjs";
import { CONTRACT, createHistory, readRecords } from "../shared/history.mjs";
import { setup, input, translated, finish } from "./fixtures/bridge.mjs";

test("display links persist with the session journal and rebuild rows; memory mode keeps none", async (t) => {
  setup(t);
  const done = await finish(await runBridge(input));
  assert.equal(done.status, "translated");
  const link = (fields) => runBridge({ operation: "link", sessionId: "session-a", ...fields });
  assert.deepEqual(await link({ requestId: done.data.requestId, row: "row-1" }), { status: "linked", persisted: true });
  const rows = await runBridge({ operation: "rows", sessionId: "session-a" });
  assert.equal(rows.status, "rows");
  assert.deepEqual(rows.rows, [
    {
      row: "row-1",
      requestId: done.data.requestId,
      direction: "input",
      original: input.text,
      translated: done.data.translated,
      submitted: done.text,
      model: done.data.model,
      thinkingLevel: done.data.thinkingLevel,
    },
  ]);
  // Another session's history, which earlier releases saved in English, maps to the originals too.
  assert.deepEqual(
    (await runBridge({ operation: "rows", sessionId: "session-b" })).recall.map((r) => [r.original, r.translated]),
    [[input.text, done.data.translated]],
  );
  assert.notEqual(
    done.text,
    done.data.translated,
    "The submitted prompt carries the language instruction the row shows",
  );
  for (const bad of [
    { requestId: "not-a-request", row: "row-1" },
    { requestId: done.data.requestId, row: "../escape" },
    { requestId: done.data.requestId, row: "" },
  ]) {
    await assert.rejects(link(bad), /Invalid display link/);
  }
  await assert.rejects(runBridge({ operation: "rows", sessionId: "../x" }), /Invalid session ID/);
  await link({ requestId: randomUUID(), row: "row-2" });
  assert.equal(
    (await runBridge({ operation: "rows", sessionId: "session-a" })).rows.length,
    1,
    "A link to an unfinished request draws nothing",
  );
  // A mod of 0.6.15 sends every row it gets to 'ids', which takes 500.
  for (let i = 0; i < 620; i++) await link({ requestId: done.data.requestId, row: `many-${i}` });
  assert.equal((await runBridge({ operation: "rows", sessionId: "session-a" })).rows.length, 500);
  const all = await runBridge({ operation: "rows", sessionId: "session-a", parts: true });
  assert.equal(all.rows.length, 621);
  assert.equal(all.rows.at(-1).row, "many-619", "Newest last");
  process.env.TRANSLATOR_NO_PERSIST = "1";
  assert.deepEqual(await link({ requestId: done.data.requestId, row: "row-3" }), {
    status: "linked",
    persisted: false,
  });
  assert.deepEqual(await runBridge({ operation: "rows", sessionId: "session-a" }), { status: "rows", rows: [] });
});

test("a continuation an earlier worker prepared finishes after an update, as one part", async (t) => {
  const f = setup(t);
  const p = await runBridge(input);
  const { endMarkers, pending: _pending, prepared, ...rest } = p.continuation,
    [part] = prepared.parts;
  // What 0.6.15 prepared: one request and its marker, the masked text in a model context.
  const v1 = {
    ...rest,
    version: 1,
    endMarker: endMarkers[0],
    expiresAt: null,
    prepared: {
      status: "prepared",
      original: prepared.original,
      output: prepared.output,
      literals: part.literals,
      context: {
        systemPrompt: prepared.systemPrompt,
        messages: [{ role: "user", content: [{ type: "text", text: part.prompt }], timestamp: 1 }],
      },
    },
  };
  const result = await runBridge({
    operation: "finish",
    sessionId: "session-a",
    continuation: v1,
    response: { isAnswered: true, text: translated(p) + "\n" + endMarkers[0] },
  });
  assert.equal(result.status, "translated", result.error);
  assert.equal(result.data.translated, "Please check `tyop/中文.ts`; do not modify.");
  assert.deepEqual(
    readRecords(f.journal).map((r) => r.status),
    ["started", "translated"],
  );
  // Cut short, it is asked of another family the way the earlier mod asks: one request.
  const retry = await runBridge({
    operation: "finish",
    sessionId: "session-a",
    continuation: v1,
    response: { isAnswered: true, text: "Please che" },
  });
  assert.equal(retry.status, "prepared");
  assert.equal(retry.request.model, "sonnet");
});

test("surface ids come from the session transcript: answer blocks by message id, mid-turn prompts by the id they were sent with", async (t) => {
  const f = setup(t);
  const old = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = join(f.dir, "claude");
  t.after(() => {
    if (old === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = old;
  });
  const ids = (sessionId, rows) => runBridge({ operation: "ids", sessionId, rows });
  assert.deepEqual(
    await ids("session-a", ["answer-row"]),
    { status: "ids", rows: [], missing: ["answer-row"] },
    "No transcript yet: every row is missing",
  );
  const workspace = join(f.dir, "claude", "projects", "-work-project");
  mkdirSync(workspace, { recursive: true });
  mkdirSync(join(f.dir, "claude", "projects", "-other-project"));
  const thinking = {
    type: "assistant",
    uuid: "thinking-row",
    message: { id: "msg_a", role: "assistant", content: [{ type: "thinking", thinking: "Checking." }] },
  };
  const rows = [
    { type: "user", uuid: "prompt-row", message: { role: "user", content: "Please check." } },
    thinking,
    thinking, // A row written twice is counted once.
    {
      type: "assistant",
      uuid: "answer-row",
      message: { id: "msg_a", role: "assistant", content: [{ type: "text", text: "Done." }] },
    },
    {
      type: "attachment",
      uuid: "folded-row",
      attachment: { type: "queued_command", prompt: "The inserted prompt.", source_uuid: "inserted-prompt" },
    },
    {
      type: "attachment",
      uuid: "other-attachment",
      attachment: { type: "nested_memory", source_uuid: "not-a-prompt" },
    },
    {
      type: "assistant",
      uuid: "first-text",
      message: { id: "msg_b", role: "assistant", content: [{ type: "text", text: "First." }] },
    },
    {
      type: "assistant",
      uuid: "tool-row",
      message: {
        id: "msg_b",
        role: "assistant",
        content: [{ type: "tool_use", id: "toolu_1", name: "Read", input: {} }],
      },
    },
    {
      type: "assistant",
      uuid: "second-text",
      message: { id: "msg_b", role: "assistant", content: [{ type: "text", text: "Second." }] },
    },
  ];
  // An assistant line without its message is skipped, not fatal.
  writeFileSync(
    join(workspace, "session-a.jsonl"),
    [...rows.slice(0, 3), { type: "assistant", uuid: "no-message" }, ...rows.slice(3)]
      .map((row) => JSON.stringify(row))
      .join("\n") + "\n{torn",
  );
  // An older copy in another workspace is not the one read.
  writeFileSync(join(f.dir, "claude", "projects", "-other-project", "session-a.jsonl"), JSON.stringify(rows[0]) + "\n");
  utimesSync(
    join(f.dir, "claude", "projects", "-other-project", "session-a.jsonl"),
    new Date(2020, 0, 1),
    new Date(2020, 0, 1),
  );
  assert.deepEqual(
    await ids("session-a", [
      "prompt-row",
      "answer-row",
      "folded-row",
      "other-attachment",
      "second-text",
      "not-stored-yet",
    ]),
    {
      status: "ids",
      missing: ["not-stored-yet"],
      rows: [
        { row: "prompt-row", ids: [] },
        // Its message's first text block, and its second block counting the thinking.
        { row: "answer-row", ids: ["msg_a-t0", "msg_a-t1"], text: "Done." },
        { row: "folded-row", ids: ["inserted-prompt"] },
        { row: "other-attachment", ids: [] },
        { row: "second-text", ids: ["msg_b-t1", "msg_b-t2"], text: "Second." },
      ],
    },
  );
  assert.deepEqual(
    (await ids("session-a", ["first-text"])).rows,
    [{ row: "first-text", ids: ["msg_b-t0"], text: "First." }],
    "One id when both counts agree",
  );
  // A linked workspace is followed, and the copy written last wins.
  const elsewhere = join(f.dir, "linked-workspace");
  mkdirSync(elsewhere);
  writeFileSync(join(elsewhere, "session-a.jsonl"), JSON.stringify({ ...rows[3], uuid: "linked-answer" }) + "\n");
  symlinkSync(elsewhere, join(f.dir, "claude", "projects", "-linked-project"), "dir");
  utimesSync(join(workspace, "session-a.jsonl"), new Date(2021, 0, 1), new Date(2021, 0, 1));
  assert.deepEqual(await ids("session-a", ["linked-answer", "answer-row"]), {
    status: "ids",
    rows: [{ row: "linked-answer", ids: ["msg_a-t0"], text: "Done." }],
    missing: ["answer-row"],
  });
  for (const bad of ["answer-row", ["../escape"], [""], Array(501).fill("row")]) {
    await assert.rejects(ids("session-a", bad), /Invalid display rows/);
  }
  await assert.rejects(ids("../x", []), /Invalid session ID/);
});

test("obsolete, cross-session, and malformed continuations are rejected", async (t) => {
  setup(t, { timeoutMs: 5000 });
  const p = await runBridge(input);
  assert.equal(p.request.timeoutMs, 5000, "A set timeoutMs bounds the native request");
  for (const change of [
    { contract: "old" },
    { version: 1 },
    { endMarkers: [] },
    { pending: undefined },
    { prepared: { ...p.continuation.prepared, original: "other" } },
  ]) {
    await assert.rejects(
      runBridge({
        operation: "finish",
        sessionId: "session-a",
        continuation: { ...p.continuation, ...change },
        response: { isAnswered: true, text: "x" },
      }),
      /obsolete/,
    );
  }
  await assert.rejects(
    runBridge({ operation: "finish", sessionId: "session-b", continuation: p.continuation }),
    /Session changed/,
  );
  await assert.rejects(runBridge({ operation: "finish" }), /continuation/);
});

// A long answer goes out in parts when the mod asks several at once (`parts`).
const LONG = Array.from(
  { length: 4 },
  (_, i) => `Paragraph ${i + 1} explains \`code ${i}\` in detail.` + " The reason and the result.".repeat(30),
).join("\n\n");
// `change` gives a part's reply, or undefined for a reply cut short before its end sentinel.
const allParts = (p, change = (text) => text.replace(/Paragraph/g, "段落")) =>
  runBridge({
    operation: "finish",
    sessionId: "session-a",
    continuation: p.continuation,
    responses: p.requests.map((request, i) => {
      const text = change(request.prompt, i);
      return {
        isAnswered: true,
        text: text === undefined ? "cut sho" : text + "\n" + p.continuation.endMarkers[p.continuation.pending[i]],
        usage: { output_tokens: 1 },
      };
    }),
  });
test("native long answers are asked in parts at once, restored and joined; one cut-short part is asked again", async (t) => {
  const f = setup(t, { outputEnabled: true });
  const legacy = await runBridge({ operation: "output", sessionId: "session-a", model: "claude-opus-5-5", text: LONG });
  assert.equal(legacy.requests.length, 1, "A mod that asks one request at a time gets the whole answer");
  const p = await runBridge({
    operation: "output",
    sessionId: "session-a",
    model: "claude-opus-5-5",
    text: LONG,
    parts: true,
    row: "answer-row",
  });
  assert.equal(p.status, "prepared");
  assert.ok(p.requests.length > 1, "Several parts");
  assert.equal(new Set(p.continuation.endMarkers).size, p.requests.length, "Each part has its own end sentinel");
  const done = await allParts(p);
  assert.equal(done.status, "translated", done.error);
  assert.equal(done.text, LONG.replace(/Paragraph/g, "段落"));
  assert.equal(done.usage.output_tokens, p.requests.length);
  assert.equal(done.linked, true, "The answer's row is linked with its translation");
  const rows = await runBridge({ operation: "rows", sessionId: "session-a" });
  assert.deepEqual(rows.rows, [{ row: "answer-row", direction: "output", translated: done.text }]);
  // Part 2 is cut short: only it is asked again, of another family.
  const again = await runBridge({
    operation: "output",
    sessionId: "session-a",
    model: "claude-opus-5-5",
    text: LONG,
    parts: true,
  });
  const retry = await allParts(again, (text, i) => (i === 1 ? undefined : text.replace(/Paragraph/g, "段落")));
  assert.equal(retry.status, "prepared");
  assert.deepEqual(retry.continuation.pending, [1]);
  assert.equal(retry.requests.length, 1);
  assert.equal(retry.request.model, "sonnet");
  const joined = await allParts(retry);
  assert.equal(joined.status, "translated", joined.error);
  assert.equal(joined.text, LONG.replace(/Paragraph/g, "段落"));
  assert.equal(joined.data.fallbackFrom, "claude-code/claude-opus-5-5");
  // A part that fails names itself.
  const broken = await runBridge({
    operation: "output",
    sessionId: "session-a",
    model: "claude-opus-5-5",
    text: LONG,
    parts: true,
  });
  const last = broken.requests.length - 1;
  const empty = await allParts(broken, (text, i) => (i === last ? "" : text));
  assert.equal(empty.status, "prepared");
  assert.deepEqual(empty.continuation.pending, [last]);
  assert.equal(empty.requests.length, 1, "Only the empty part is retried");
  const failed = await allParts(empty, () => "");
  assert.equal(failed.status, "failed");
  assert.equal(failed.error, `Translator returned an empty response (part ${last + 1} of ${last + 1})`);
  assert.equal(existsSync(f.cache), false);
});

test("a fork is tied to the session it continues by its transcript or by a row it draws, never by time", async (t) => {
  const f = setup(t);
  const old = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = join(f.dir, "claude");
  t.after(() => {
    if (old === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = old;
  });
  const done = await finish(await runBridge(input));
  await runBridge({ operation: "link", sessionId: "session-a", requestId: done.data.requestId, row: "parent-row" });
  const workspace = join(f.dir, "claude", "projects", "-work");
  mkdirSync(workspace, { recursive: true });
  writeFileSync(
    join(workspace, "session-a.jsonl"),
    JSON.stringify({ type: "user", uuid: "parent-row", sessionId: "session-a" }) + "\n",
  );
  // A session written since, whose rows the fork does not show.
  writeFileSync(
    join(f.dir, "claude-sessions", "session-z.jsonl"),
    [
      { requestId: "z", status: "translated", direction: "output", translated: "新的。" },
      { requestId: "z", linkedRow: "z-row" },
    ]
      .map((r) => JSON.stringify(r))
      .join("\n") + "\n",
  );
  writeFileSync(
    join(workspace, "session-z.jsonl"),
    JSON.stringify({ type: "user", uuid: "z-row", sessionId: "session-z" }) + "\n",
  );
  utimesSync(join(workspace, "session-z.jsonl"), new Date(Date.now() + 60000), new Date(Date.now() + 60000));
  // --fork-session: its transcript, written only at its first prompt, names nothing.
  const rows = (fields) =>
    runBridge({ operation: "rows", sessionId: "fork-1", fork: true, workspace: "-work", parts: true, ...fields });
  const fork = await rows();
  assert.deepEqual([fork.rows, fork.parent, fork.orphan], [[], undefined, true], "No session stands in for the parent");
  const tied = await rows({ seen: ["unlinked-row", "parent-row"] });
  assert.deepEqual(
    [tied.rows.map((row) => row.row), tied.parent, tied.orphan],
    [["parent-row"], "session-a", undefined],
  );
  assert.deepEqual(
    [(await rows({ seen: ["unlinked-row"] })).parent, (await rows({ seen: ["../x", 4] })).orphan],
    [undefined, true],
  );
  assert.deepEqual(
    (await runBridge({ operation: "rows", sessionId: "fork-1" })).rows,
    [],
    "Not a fork: only its own journal",
  );
  // A copy of the transcript keeps its rows' session ids; a branch names forkedFrom.
  writeFileSync(
    join(workspace, "copy-1.jsonl"),
    JSON.stringify({ type: "user", uuid: "parent-row", sessionId: "session-a" }) + "\n",
  );
  const copy = await runBridge({ operation: "rows", sessionId: "copy-1" });
  assert.equal(copy.parent, "session-a");
  assert.deepEqual(
    copy.rows.map((row) => row.row),
    ["parent-row"],
  );
  writeFileSync(
    join(workspace, "branch-1.jsonl"),
    JSON.stringify({
      type: "user",
      uuid: "x",
      sessionId: "branch-1",
      forkedFrom: { sessionId: "session-a", messageUuid: "parent-row" },
    }) + "\n",
  );
  assert.equal((await runBridge({ operation: "rows", sessionId: "branch-1" })).parent, "session-a");
  // A conversation moved to the background: the parent names it continued-in.
  writeFileSync(
    join(workspace, "session-b.jsonl"),
    JSON.stringify({ type: "continued-in", sessionId: "session-b", continuedInSessionId: "moved-1" }) + "\n",
  );
  assert.equal(
    (await runBridge({ operation: "rows", sessionId: "moved-1", fork: true, workspace: "-work" })).parent,
    "session-b",
  );
  for (const workspace of ["..", "../x", "a/b"])
    assert.deepEqual(
      (await runBridge({ operation: "rows", sessionId: "fork-2", fork: true, workspace, seen: ["parent-row"] })).rows,
      [],
    );
  // Memory-only mode keeps no journals, but a parent the transcript names still lends its settings.
  process.env.TRANSLATOR_NO_PERSIST = "1";
  assert.deepEqual(await runBridge({ operation: "rows", sessionId: "branch-1" }), {
    status: "rows",
    rows: [],
    parent: "session-a",
  });
  assert.deepEqual(await rows({ seen: ["parent-row"] }), { status: "rows", rows: [] });
});

test("native no-persistence mode leaves no history or sidecar, including after finish", async (t) => {
  const f = setup(t);
  process.env.TRANSLATOR_NO_PERSIST = "1";
  const p = await runBridge(input);
  assert.equal(p.continuation.trace.traceFile, undefined);
  assert.equal((await finish(p)).status, "translated");
  assert.deepEqual(readdirSync(f.dir), ["config.json"]);
  assert.equal((await runBridge(input)).status, "prepared", "No cross-worker disk cache in no-persist mode");
});

test("bypasses never prepare a completion or write a journal", async (t) => {
  const f = setup(t);
  for (const req of [
    { ...input, text: "English tyop" },
    { ...input, text: "Read `中文`" },
    { ...input, modes: { enabled: false } },
    { operation: "output", sessionId: "session-a", text: "English", modes: {} },
    { operation: "output", sessionId: "session-a", text: "已经是中文", modes: { outputEnabled: true } },
  ])
    assert.equal((await runBridge(req)).status, "skipped");
  assert.deepEqual(readdirSync(f.dir), ["config.json"]);
});

test("global disable takes precedence over native session overrides; cache-off forces a fresh completion", async (t) => {
  const f = setup(t, { cacheEnabled: false });
  createHistory(f.cache).put({ status: "translated", original: input.text, translated: "Cached", contract: CONTRACT });
  assert.equal((await runBridge(input)).status, "prepared");
  process.env.TRANSLATOR_DISABLE = "1";
  assert.equal((await runBridge({ ...input, modes: { enabled: true } })).status, "skipped");
  assert.equal((await runBridge({ operation: "config", modes: { enabled: true } })).config.enabled, false);
});

test("bridge validates operations/session IDs and config validates all new and existing fields", async (t) => {
  setup(t);
  for (const value of [
    null,
    {},
    { ...input, operation: "bad" },
    { ...input, text: null },
    { ...input, sessionId: "../escape" },
    { ...input, sessionId: "x".repeat(81) },
  ])
    await assert.rejects(runBridge(value));
  for (const value of [
    { claudeBackend: "auto" },
    { claudeModel: "" },
    { claudeModel: " " },
    { claudeModel: 1 },
    { thinkingLevel: "off" },
    { thinkingLevel: "minimal" },
    { thinkingLevel: "Medium" },
    { thinkingLevel: null },
    { timeoutMs: 120001 },
    { timeoutMs: 1.5 },
    { cacheEnabled: 0 },
    { outputEnabled: "true" },
    { appendLanguageInstruction: null },
    { provider: "", model: "x" },
  ])
    assert.throws(() => validateConfig(value));
  assert.equal(validateConfig({}).claudeModel, null, "Default: the session's own model");
  assert.equal(validateConfig({}).thinkingLevel, "medium");
  for (const thinkingLevel of THINKING_LEVELS)
    assert.equal(validateConfig({ thinkingLevel, claudeModel: null }).thinkingLevel, thinkingLevel);
});

for (const direction of ["input", "output"])
  test(`native session model and thinking overrides drive actual ${direction} requests`, async (t) => {
    setup(t, { claudeModel: "sonnet", thinkingLevel: "low", cacheEnabled: false, outputEnabled: true });
    const request = { ...input, operation: direction, text: direction === "input" ? input.text : "Read `src.ts`." };
    const defaults = await runBridge(request);
    assert.equal(defaults.request.model, "sonnet");
    assert.equal(defaults.request.effort, "low");
    for (const thinkingLevel of THINKING_LEVELS) {
      const prepared = await runBridge({
        ...request,
        modes: { translatorModel: "claude-opus-5-5[1m]", thinkingLevel },
      });
      assert.equal(prepared.request.model, "claude-opus-5-5[1m]");
      assert.equal(prepared.request.effort, thinkingLevel);
      assert.equal(prepared.continuation.trace.model, "claude-code/claude-opus-5-5[1m]");
      assert.equal(prepared.continuation.trace.thinkingLevel, thinkingLevel);
    }
    const following = await runBridge({ ...request, model: "haiku", modes: { translatorModel: "follow" } });
    assert.equal(following.request.model, "haiku", "Explicit follow overrides a configured translation pin");
    assert.equal(following.request.effort, "low", "No thinking override retains the configured default");
    assert.equal((await runBridge(request)).request.model, "sonnet", "An override never changes config.json");
  });

for (const direction of ["input", "output"])
  test(`Pi session overrides reach the actual ${direction} completion config; follow resets both provider and model`, async (t) => {
    setup(t, { claudeBackend: "pi", provider: "configured", model: "base", outputEnabled: true, cacheEnabled: false });
    const configs = [];
    const complete = (context, { config }) => {
      configs.push(config);
      const source = context.messages[0].content[0].text;
      return {
        stopReason: "stop",
        content: [
          {
            type: "text",
            text:
              direction === "input"
                ? source.replace("请检查", "Please check").replace("，不要修改。", "; do not modify.")
                : source.replace("Read", "读取"),
          },
        ],
      };
    };
    const request = { ...input, operation: direction, text: direction === "input" ? input.text : "Read `src.ts`." };
    const pinned = await runBridge(
      { ...request, modes: { translatorModel: "openrouter/anthropic/claude-sonnet-4.6", thinkingLevel: "xhigh" } },
      { complete },
    );
    assert.equal(pinned.status, "translated");
    assert.equal(configs[0].provider, "openrouter");
    assert.equal(configs[0].model, "anthropic/claude-sonnet-4.6");
    assert.equal(configs[0].thinkingLevel, "xhigh");
    assert.equal(pinned.data.model, "openrouter/anthropic/claude-sonnet-4.6");
    const following = await runBridge({ ...request, modes: { translatorModel: "follow" } }, { complete });
    assert.equal(configs[1].provider, null);
    assert.equal(configs[1].model, null);
    assert.equal(configs[1].thinkingLevel, "medium");
    assert.equal(following.data.model, "Pi configured default", "Follow is not the Claude session model");
  });

test("malformed session overrides are ignored, never a reason to stop translating", async (t) => {
  const f = setup(t, { claudeBackend: "pi" });
  for (const modes of [null, []]) await assert.rejects(runBridge({ ...input, modes }));
  // A saved value the configuration no longer takes (a native pin after a switch
  // to the Pi backend) is ignored like an unknown key; only a new change is refused.
  for (const modes of [
    { enabled: "on" },
    { translatorModel: "sonnet" },
    { translatorModel: "provider/" },
    { translatorModel: "/model" },
    { translatorModel: "provider//model" },
    { translatorModel: "provider/model extra" },
    { translatorModel: "provider/model\n" },
    { translatorModel: "" },
    { thinkingLevel: "off" },
    { thinkingLevel: null },
  ]) {
    const { config } = await runBridge({ operation: "config", modes });
    assert.deepEqual(
      [config.enabled, config.provider, config.model, config.thinkingLevel],
      [true, null, null, "medium"],
    );
  }
  // A key saved by an older or newer mod is ignored: it never reaches the main
  // model or any other setting, and it does not stop translation.
  const ignored = await runBridge({
    operation: "config",
    modes: { mainModel: "sonnet", futureSwitch: true, outputEnabled: true },
  });
  assert.equal(ignored.status, "config");
  assert.equal(ignored.config.outputEnabled, true);
  assert.equal(Object.hasOwn(ignored.config, "mainModel") || Object.hasOwn(ignored.config, "futureSwitch"), false);
  assert.deepEqual(readdirSync(f.dir), ["config.json"]);
  process.env.TRANSLATOR_DISABLE = "1";
  const config = await runBridge({
    operation: "config",
    modes: { enabled: true, thinkingLevel: "max", translatorModel: "provider/model" },
  });
  assert.equal(config.inputLocked, true);
  assert.equal(config.config.enabled, false);
  assert.equal(config.config.thinkingLevel, "max");
});

for (const operation of ["input", "output"])
  test(`cancelling the Pi ${operation} backend ignores a late successful completion`, async (t) => {
    const f = setup(t, { claudeBackend: "pi", outputEnabled: true });
    const controller = new AbortController();
    let release;
    const late = new Promise((resolve) => {
      release = resolve;
    });
    const run = runBridge(
      { ...input, operation, text: operation === "input" ? input.text : "Read `src.ts`." },
      {
        signal: controller.signal,
        complete: () => {
          controller.abort();
          return late;
        },
      },
    );
    assert.equal((await run).status, "cancelled");
    release({ stopReason: "stop", content: [{ type: "text", text: "Late reply" }] });
    assert.equal(existsSync(f.cache), false);
    assert.equal(readRecords(f.journal).at(-1).status, "cancelled");
  });

test("rows follow a conversation's lineage up to its root, nearest ancestor first, and survive unreadable files", async (t) => {
  const f = setup(t);
  const old = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = join(f.dir, "claude");
  t.after(() => {
    if (old === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = old;
  });
  const workspace = join(f.dir, "claude", "projects", "-work");
  mkdirSync(workspace, { recursive: true });
  mkdirSync(join(f.dir, "claude-sessions"), { recursive: true });
  const journal = (id, rows) =>
    writeFileSync(
      join(f.dir, "claude-sessions", `${id}.jsonl`),
      rows
        .flatMap(([row, translated]) => [
          { requestId: row, status: "translated", direction: "output", translated },
          { requestId: row, linkedRow: row },
        ])
        .map((r) => JSON.stringify(r))
        .join("\n") + "\n",
    );
  const transcript = (id, rows) =>
    writeFileSync(join(workspace, `${id}.jsonl`), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  journal("root", [
    ["root-row", "根。"],
    ["shared-row", "旧的。"],
  ]);
  journal("mid", [["shared-row", "新的。"]]);
  transcript("root", [{ type: "user", uuid: "root-row", sessionId: "root" }]);
  // A /branch of a /branch: each names only its own parent, on its own first row.
  transcript("mid", [
    { type: "user", uuid: "m", sessionId: "mid", forkedFrom: { sessionId: "root", messageUuid: "root-row" } },
  ]);
  transcript("leaf", [
    { type: "user", uuid: "l", sessionId: "leaf", forkedFrom: { sessionId: "mid", messageUuid: "m" } },
  ]);
  const leaf = await runBridge({ operation: "rows", sessionId: "leaf", parts: true });
  assert.equal(leaf.parent, "mid", "The nearest ancestor lends its settings");
  assert.deepEqual(
    leaf.rows.map((row) => [row.row, row.translated]),
    [
      ["root-row", "根。"],
      ["shared-row", "新的。"],
    ],
  );
  // A copy of a copy (the desktop app's Fork of a fork) names the copy it was made from.
  transcript("copy-2", [
    { type: "user", uuid: "root-row", sessionId: "root" },
    { type: "user", uuid: "c1", sessionId: "copy-1" },
    { type: "user", uuid: "c2", sessionId: "copy-2" },
  ]);
  assert.equal((await runBridge({ operation: "rows", sessionId: "copy-2" })).parent, "copy-1");
  // An ancestor's journal that cannot be read lends nothing; the session's own rows still draw.
  rmSync(join(f.dir, "claude-sessions", "mid.jsonl"));
  mkdirSync(join(f.dir, "claude-sessions", "mid.jsonl"));
  journal("leaf", [["leaf-row", "叶。"]]);
  assert.deepEqual(
    (await runBridge({ operation: "rows", sessionId: "leaf", parts: true })).rows.map((row) => row.row),
    ["root-row", "shared-row", "leaf-row"],
  );
  // A transcript that cannot be stat'ed leaves the other candidates of a fork.
  symlinkSync(join(f.dir, "nowhere"), join(workspace, "dangling.jsonl"));
  journal("root", [["root-row", "根。"]]);
  const fork = await runBridge({
    operation: "rows",
    sessionId: "fork-1",
    fork: true,
    workspace: "-work",
    seen: ["root-row"],
    parts: true,
  });
  assert.equal(fork.parent, "root");
});

test("recall carries only the pairs that map a stored English back to its original", async (t) => {
  setup(t);
  const done = await finish(await runBridge(input));
  const [pair] = (await runBridge({ operation: "rows", sessionId: "other" })).recall;
  assert.deepEqual(pair, { original: input.text, translated: done.data.translated, submitted: done.text });
});

// A worker process of the real bridge, and the first line it writes.
function bridgeProcess(input, env) {
  const child = spawn(process.execPath, [fileURLToPath(new URL("../claude-code/bridge.mjs", import.meta.url))], {
    env: { ...process.env, ...env },
    stdio: ["pipe", "pipe", "ignore"],
  });
  child.stdin.end(JSON.stringify(input));
  let out = "";
  child.line = new Promise((resolve) =>
    child.stdout.on("data", (chunk) => {
      out += chunk;
      if (out.includes("\n")) resolve(JSON.parse(out.split("\n")[0]));
    }),
  );
  child.ended = new Promise((resolve) => child.on("exit", resolve));
  return child;
}

test(
  "an answer's lease: a second copy waits while the first lives, and skips the answer once it is translated",
  { timeout: 20000 },
  async (t) => {
    setup(t, { outputEnabled: true });
    const temp = mkdtempSync(join(tmpdir(), "translator-lease-test-"));
    const old = process.env.TMPDIR;
    process.env.TMPDIR = temp;
    t.after(() => {
      if (old === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = old;
      rmSync(temp, { recursive: true, force: true });
    });
    const lease = { operation: "lease", sessionId: "session-a", lease: "turn-1:0" };
    const first = bridgeProcess(lease, { TMPDIR: temp });
    assert.deepEqual(await first.line, { status: "held" });
    const second = bridgeProcess(lease, { TMPDIR: temp });
    let waited = true;
    void second.line.then(() => {
      waited = false;
    });
    await new Promise((resolve) => setTimeout(resolve, 900));
    assert.equal(waited, true, "Waits while the first copy lives");
    first.kill("SIGTERM"); // That copy released it, or unloaded.
    assert.deepEqual(await second.line, { status: "held" });
    second.kill("SIGTERM");
    await second.ended;
    // The copy that held it translated the answer: a later copy is told so.
    const done = await runBridge(
      {
        operation: "output",
        sessionId: "session-a",
        turnId: "turn-1",
        lease: "turn-1:0",
        text: "Read the guide.",
        modes: {},
      },
      { complete: async () => ({ stopReason: "stop", content: [{ type: "text", text: "阅读指南。" }] }) },
    );
    assert.equal(done.status, "translated");
    const third = bridgeProcess(lease, { TMPDIR: temp });
    assert.deepEqual(await third.line, { status: "done" });
    await third.ended;
  },
);

test("Claude Code's history file gets the original for each line an earlier release saved in English", async (t) => {
  const f = setup(t);
  const old = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = join(f.dir, "claude");
  t.after(() => {
    if (old === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = old;
  });
  const done = await finish(await runBridge(input));
  const at = Date.parse(done.data.completedAt);
  mkdirSync(join(f.dir, "claude"), { recursive: true });
  const line = (display, sessionId, timestamp) =>
    JSON.stringify({ display, pastedContents: {}, timestamp, project: "/work", sessionId });
  const lines = [
    line(done.text, "session-a", at + 1000),
    line(done.text, "session-b", at + 1000),
    line(done.text, "session-a", at + 7_200_000),
    "not json",
    line("Typed in English", "session-a", at + 2000),
  ];
  const path = join(f.dir, "claude", "history.jsonl");
  writeFileSync(path, lines.join("\n") + "\n");
  mkdirSync(`${path}.lock`); // Claude Code is appending under its lock.
  const pass = runBridge({ operation: "history" });
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(readFileSync(path, "utf8"), lines.join("\n") + "\n", "Not replaced while Claude Code holds the lock");
  rmdirSync(`${path}.lock`);
  assert.deepEqual(await pass, { status: "history", restored: 1 });
  assert.equal(existsSync(`${path}.lock`), false, "Its own lock is released");
  assert.deepEqual(readdirSync(join(f.dir, "claude")), ["history.jsonl"], "No copy is left behind");
  const after = readFileSync(path, "utf8").split("\n");
  assert.equal(JSON.parse(after[0]).display, input.text, "Saved by the session that translated it, at that time");
  assert.deepEqual(after.slice(1), [...lines.slice(1), ""], "Every other line is kept byte for byte");
  assert.deepEqual(
    await runBridge({ operation: "history" }),
    { status: "history", restored: 0 },
    "A line is read once",
  );
  process.env.TRANSLATOR_NO_PERSIST = "1";
  assert.deepEqual(await runBridge({ operation: "history" }), { status: "history", restored: 0 });
});
