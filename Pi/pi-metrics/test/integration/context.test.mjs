import assert from "node:assert/strict";
import test from "node:test";
import { tokenScale, tokensOf } from "../../src/dashboard-view/parts.ts";
import { openEngine, text } from "../support/engine.mjs";

const RULES =
  '<project_instructions path="/global/AGENTS.md">Test every change.</project_instructions>' +
  '<project_instructions path="/project/AGENTS.md">Project rule.</project_instructions>';
const SKILLS =
  "<available_skills><skill><name>rex</name><description>Panes</description></skill>" +
  "<skill><name>git</name><description>Commits</description></skill></available_skills>";
const tool = (name, description = "", more = {}) => ({ name, description, ...more });
const TOOLS = [
  tool("read", "Read a file", { exposure: "direct", sourceInfo: { source: "builtin" } }),
  tool("codemode", "Run a script", { exposure: "model-only" }),
  tool("mcp__github__search", "Search", { exposure: "model-only", sourceInfo: { source: "mcp" } }),
  tool("sleeper", "Off", { exposure: "hidden" }),
];
const injected = (customType, content) => ({ role: "custom", customType, content, timestamp: 9 });

const byKey = ({ contents }) => Object.fromEntries(contents.categories.map((category) => [category.key, category]));
const names = (category) => category.items.map(({ name }) => name);

test("a request is broken down into what Pi, extensions, the user and the model put into it", (t) => {
  const s = openEngine(t, {
    settings: { codemode: { mode: "only" } },
    tools: TOOLS,
    active: TOOLS.slice(0, 3),
    commands: [{ name: "rex", source: "skill", description: "Panes" }],
  });
  s.user("Explain the prompt.");
  s.sm.appendCustomMessageEntry("reminder", "Kept in the session.", true);
  const sections = {
    preamble: "You are Pi.",
    rules: "Be exact.",
    model: "Selected model.",
    project_context: RULES,
    skills: SKILLS,
    codemode: "Namespaces: mcp__github",
    rex_terminal: "Active block.",
  };
  const messages = [
    { role: "system", content: "", sections, toolsAdded: TOOLS.slice(0, 3) },
    { role: "user", content: "Explain the prompt.", timestamp: 1 },
    injected("reminder", "Kept in the session."),
    injected("hook", "SENT ONCE"),
  ];
  s.request(messages);
  const parts = byKey(s.view);
  assert.deepEqual(names(parts.system_prompt), ["System: preamble", "System: rules", "System: model"]);
  assert.deepEqual(names(parts.rules_context), ["/global/AGENTS.md", "/project/AGENTS.md"]);
  assert.deepEqual(names(parts.skills), ["rex", "git"]);
  assert.deepEqual(
    names(parts.tool_defs),
    ["Codemode Tools & Namespaces", "codemode", "mcp__github__search"],
    "with codemode alone, a direct tool stands in its description",
  );
  assert.deepEqual(names(parts.harness_injected), [
    "Section: rex_terminal",
    "Injected (reminder) #2",
    "Injected (hook) #3",
  ]);
  assert.deepEqual(
    parts.harness_injected.items.map(({ isEphemeral }) => isEphemeral),
    [false, false, true],
  );
  assert.deepEqual(
    s.view.contents.deferred.map(({ key, items }) => [key, names({ items })]),
    [
      ["inactive_tools", ["sleeper"]],
      ["deferred_skills", ["rex"]],
    ],
  );
  const read = (blockId) => s.feed.answer({ kind: "context", blockId });
  assert.equal(read("ephemeral:3").content, "SENT ONCE");
  assert.equal(read("sys:harness:rex_terminal").content, "Active block.");
  assert.match(read("sys:skill:1:git").content, /^<skill><name>git<.*Commits.*<\/skill>$/);
  assert.deepEqual(
    [read("sys:project:1").content, read("sys:project:1").sourcePath],
    ["Project rule.", "/project/AGENTS.md"],
  );
  assert.match(read("tool:codemode").content, /^codemode\nRun a script$/);
  assert.equal(read("nothing"), null);
  assert.doesNotMatch(JSON.stringify(s.sm.getEntries()), /SENT ONCE/);

  const answer = [
    { type: "thinking", thinking: "Thought." },
    { type: "text", text: "Answer." },
    { type: "toolCall", id: "c", name: "read", arguments: { path: "a" } },
  ];
  s.reply(answer, { input: 2000, output: 100, cacheRead: 18_000 });
  s.request([...messages, { role: "assistant", content: answer, timestamp: 2 }]);
  const grown = byKey(s.view);
  assert.deepEqual([grown.assistant_thinking, grown.assistant_text, grown.tool_calls_results].map(names), [
    ["Thinking #4"],
    ["Assistant #4"],
    ["Tool Calls #4"],
  ]);
});

test("a system message in the middle of a session replaces, removes and adds sections and tools", (t) => {
  const s = openEngine(t);
  s.request([
    {
      role: "system",
      content: "",
      sections: { preamble: "p".repeat(400), skills: SKILLS },
      toolsAdded: [tool("read", "d".repeat(200))],
    },
    { role: "user", content: "hello", timestamp: 2 },
    {
      role: "system",
      content: "",
      sections: { skills: null, rex_terminal: "r".repeat(1200) },
      toolsAdded: [tool("late", "d".repeat(400))],
      toolsRemoved: [{ name: "read" }],
    },
  ]);
  const parts = byKey(s.view);
  assert.equal(parts.skills, undefined);
  assert.equal(parts.harness_injected.rawChars, 1200, "a section added later counts once");
  assert.deepEqual(names(parts.tool_defs), ["late"]);
});

test("the parts add up to what the provider counted, and the cached prefix is marked only once it was read", (t) => {
  const s = openEngine(t);
  const system = { role: "system", content: "", sections: { preamble: "p".repeat(4000) } };
  const first = { role: "user", content: "u".repeat(4000), timestamp: 1 };
  s.user(first.content);
  s.request([system, first]);
  assert.deepEqual([s.view.context.cacheBoundaryTokens, s.view.context.isEstimated], [null, true]);
  s.reply("a".repeat(4000), { input: 1000, output: 500, cacheRead: 2500 });
  const answer = { role: "assistant", content: text("a".repeat(4000)), timestamp: 2 };
  const second = { role: "user", content: "and now?", timestamp: 3 };
  s.user(second.content);
  s.request([system, first, answer, second]);
  const view = s.view;
  const { context } = view;
  const scale = tokenScale(view);
  const sum = view.contents.categories.reduce((total, { rawChars }) => total + tokensOf(rawChars, scale), 0);
  assert.ok(Math.abs(sum - context.usedTokens) <= 2, `${sum} of ${context.usedTokens}`);
  assert.deepEqual([context.isEstimated, context.cacheBoundaryTokens], [false, 2500]);
  const { items, shared } = byKey(s.view).user_messages;
  assert.deepEqual([...items.map((item) => item.isShared), shared], [true, false, 1]);
});

test("what a context hook adds is told from the messages the session has by its text", (t) => {
  const s = openEngine(t);
  s.user(text("a stored question"));
  s.request([
    { role: "user", content: text("a stored question"), timestamp: 77 },
    { role: "user", content: text("a note of a context hook"), timestamp: 77 },
  ]);
  const parts = byKey(s.view);
  assert.deepEqual([names(parts.user_messages).length, names(parts.harness_injected)], [1, ["Ephemeral User #1"]]);
});

test("appending to a request does not hide a rewrite in the middle of its old messages", (t) => {
  const s = openEngine(t);
  const messages = ["first", "second", "third", "fourth"].map((content, timestamp) => ({
    role: "user",
    content,
    timestamp,
  }));
  s.request(messages);
  for (const replacement of ["new value", "same size"]) {
    messages[2].content = replacement;
    messages.push({ role: "user", content: "one more", timestamp: messages.length });
    s.request(messages);
    const { blockId } = byKey(s.view).user_messages.items[2];
    assert.equal(s.feed.answer({ kind: "context", blockId }).content, replacement);
  }
});

test("a hook cannot pass off equal-length text as a stored message, even at the same time", (t) => {
  const s = openEngine(t);
  s.user("a");
  s.request([
    { role: "user", content: "x", timestamp: 77 },
    { role: "user", content: "y", timestamp: 1 },
    { role: "user", content: text("a"), timestamp: 77 },
  ]);
  const parts = byKey(s.view);
  assert.deepEqual(names(parts.user_messages), ["User #2: a"]);
  assert.deepEqual(names(parts.harness_injected), ["Ephemeral User #0", "Ephemeral User #1"]);
});

test("a stored occurrence matches just once, preferring its own timestamp to an earlier copy", (t) => {
  const s = openEngine(t);
  s.user("again");
  assert.equal(byKey(s.view).user_messages.items.length, 1);
  const copy = { role: "user", content: "again", timestamp: 9 };
  s.request([copy]);
  assert.equal(byKey(s.view).user_messages.items.length, 1);
  s.request([copy, { ...copy, timestamp: 1 }, copy]);
  const parts = byKey(s.view);
  assert.deepEqual(names(parts.user_messages), ["User #1: again"]);
  assert.deepEqual(names(parts.harness_injected), ["Ephemeral User #0", "Ephemeral User #2"]);
});

test("a request after a context edit matches only the replacement, before the dashboard opens", (t) => {
  const s = openEngine(t);
  const old = s.user("old");
  s.sm.appendContextEdit(old, { content: "replacement" });
  s.request([...s.sm.buildSessionProjection().messages, { role: "user", content: "old", timestamp: 1 }]);
  const parts = byKey(s.view);
  assert.deepEqual(names(parts.user_messages), ["User #0: replacement"]);
  assert.deepEqual(names(parts.harness_injected), ["Ephemeral User #1"]);
});

test("a prompt that was rewritten is read anew, also one without a system message", (t) => {
  const s = openEngine(t);
  const first = { role: "user", content: "first", timestamp: 1 };
  const second = { role: "user", content: "second", timestamp: 2 };
  s.user("first");
  s.user("second");
  s.request([first]);
  s.request([{ ...first, content: "first, but longer" }, second]);
  const parts = byKey(s.view);
  assert.equal(parts.user_messages.rawChars + (parts.harness_injected?.rawChars ?? 0), 23);
  assert.equal(parts.system_prompt, undefined);
});

test("a compaction or an edit changes the breakdown at once, and nothing is cached any more", (t) => {
  const s = openEngine(t);
  const characters = () => byKey(s.view).user_messages?.rawChars;
  const old = s.user("past".repeat(4000));
  assert.equal(characters(), 16_000);
  s.sm.appendContextEdit(old, { content: "updated" });
  s.user("tail");
  s.engine.sync(s.ctx);
  assert.equal(characters(), 11);
  assert.equal(
    s.engine.session.meter.usage.tokens,
    s.ctx.getContextUsage().tokens,
    "one step can hold an edit and more",
  );
  s.reply("", { input: 1000, output: 10, cacheRead: 3000 });
  const kept = s.user("keep this");
  s.request(s.sm.buildSessionProjection().messages);
  assert.equal(s.view.context.cacheBoundaryTokens, 3000);
  assert.deepEqual(s.engine.session.meter.reading, {
    tokens: 4010,
    pending: 3,
    contextWindow: 200_000,
    percent: 2.005,
    basis: "reported",
  });
  s.sm.appendCompaction("summary", kept, 4010);
  s.engine.sync(s.ctx);
  const compacted = s.view.context;
  assert.deepEqual([characters(), compacted.cacheBoundaryTokens], [9, null]);
  assert.equal(s.engine.session.meter.reading.tokens, null, "nobody knows it before the next reply");
  s.engine.restore(s.ctx);
  assert.equal(s.view.context.usedTokens, compacted.usedTokens);
  s.sm.appendContextEdit(kept, { content: "new" });
  assert.equal(characters(), 3);
});

test("while a reply streams, its provider's count is shown, with the room below the model's own reserve", (t) => {
  const s = openEngine(t, {
    settings: {
      compaction: { reserveTokens: 1, modelOverrides: { "anthropic/claude-sonnet-4-5": { reserveTokens: 64_000 } } },
    },
  });
  assert.equal(s.engine.observeContext(20_000, 160_000), true);
  assert.equal(s.engine.observeContext(20_000, 160_000), false, "nothing new");
  const { usedTokens, percent, isEstimated, toCompactionTokens } = s.view.context;
  assert.deepEqual([usedTokens, percent, isEstimated, toCompactionTokens], [20_000, 12.5, false, 76_000]);
  s.engine.refreshContext(s.ctx);
  assert.notEqual(s.view.context.usedTokens, 20_000);
});
