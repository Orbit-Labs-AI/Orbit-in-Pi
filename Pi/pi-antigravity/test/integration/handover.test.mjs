import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DIGEST_PREAMBLE } from "../../src/history/digest.ts";
import { says } from "../support/agy.mjs";
import { PiWithAgy } from "../support/pi.mjs";
import { call, claude, DOT, image, result, user } from "../support/transcript.mjs";

/** Where AGY 1.6.1 cuts the text of one message, whatever the model. */
const AGY_CUTS_AT = 191_400;
/** The largest system prompt seen to arrive whole. */
const SYSTEM_PROMPT_ARRIVES_AT = 920_000;

const bytes = (text) => Buffer.byteLength(text);
const lines = (count, width = 60) =>
  Array.from({ length: count }, (_, i) => `line ${i} ${"x".repeat(width)}`).join("\n");
const savedFile = (text) => /(?:saved to:|all of its text is in) (\S+\.txt)/.exec(text)?.[1];

/** The blocks of the `number`th prompt: the history AGY is handed, and what the user asks. */
function prompt(pi, number = 1) {
  const blocks = pi.agy.requests("session/prompt")[number - 1].prompt;
  return {
    history: blocks[0].type === "resource" ? blocks[0].resource.text : undefined,
    text: blocks.at(-1).text,
    images: blocks
      .filter(({ type }) => type === "image")
      .map(({ data }) => (data === DOT.data ? "the prompt's own" : Buffer.from(data, "base64").toString())),
  };
}

async function askWithHistory(t, history, text = "go on", options) {
  const pi = await PiWithAgy.start(t, { history });
  await pi.ask(text, options);
  await pi.close();
  return prompt(pi);
}

test("a first prompt goes out as the user wrote it, below Pi's system prompt", async (t) => {
  const pi = await PiWithAgy.start(t);
  await pi.ask("Hello");
  assert.deepEqual(prompt(pi), { history: undefined, text: "Hello", images: [] });
  const [{ mcpServers }] = pi.agy.requests("session/new");
  assert.deepEqual(mcpServers, [], "the carrier has Pi's tools in its home");
  assert.match(pi.agy.systemPrompts.at(-1), /running? .*inside the pi coding agent harness/);
});

test("AGY gets what another model did in between, once, and nothing it has already", async (t) => {
  const pi = await PiWithAgy.start(t);
  await pi.ask("first question");
  await pi.use("other/other-model");
  pi.otherSays("the other model's answer");
  await pi.ask("second question");
  await pi.use("antigravity-1/gemini-4-neon");
  await pi.ask("third question");
  await pi.ask("fourth question");
  const third = prompt(pi, 2);
  assert.equal(third.text, "third question");
  assert.ok(third.history.startsWith(DIGEST_PREAMBLE));
  assert.match(third.history, /\[user\]\nsecond question/);
  assert.match(third.history, /\[assistant \(other\/other-model\)\]\nthe other model's answer/);
  assert.doesNotMatch(third.history, /first question/);
  assert.equal(prompt(pi, 3).history, undefined, "a session that stays on AGY repeats nothing");
  assert.equal(pi.agy.requests("session/new").length, 1);
});

test("a command that needs AGY's own tools moves to its other profile and back, and each side hears what it missed", async (t) => {
  const pi = await PiWithAgy.start(t, { scenario: { prompts: [{ updates: [says("ANSWER ONE")] }] } });
  await pi.ask("first question");
  await pi.ask("/goal keep the secret CODE-777");
  await pi.ask("what was the goal?");
  const [, goal, back] = pi.agy.requests().filter(({ method }) => method === "session/prompt");
  assert.deepEqual(
    pi.agy
      .requests()
      .filter(({ method }) => method === "session/prompt")
      .map(({ profile }) => profile),
    ["strict", "orchestration", "strict"],
  );
  assert.match(goal.params.prompt[0].resource.text, /first question[^]*ANSWER ONE/);
  assert.equal(
    goal.params.prompt[1].text,
    "/goal keep the secret CODE-777",
    "AGY expands a command only at the very start",
  );
  assert.match(back.params.prompt[0].resource.text, /CODE-777/);
  assert.doesNotMatch(back.params.prompt[0].resource.text, /ANSWER ONE/, "its own answer is not repeated");
  assert.equal(back.params.sessionId, pi.binding().strictSessionId);
});

test("/plan in front of another command runs that command in plan mode", async (t) => {
  const pi = await PiWithAgy.start(t);
  await pi.ask("/plan /grill-me design the API");
  await pi.ask("/plan write it down");
  const modes = pi.agy
    .requests("session/set_config_option")
    .filter(({ configId }) => configId === "mode")
    .map(({ value }) => value);
  assert.equal(prompt(pi, 1).text, "/grill-me design the API");
  assert.equal(prompt(pi, 2).text, "/plan write it down");
  assert.deepEqual(modes, ["plan", "accept-edits"], "/plan by itself is AGY's own command");
});

test("another model's conversation is handed over in full while it fits, recent tool results in more detail", async (t) => {
  const history = Array.from({ length: 24 }, (_, i) => [
    user(`question ${i}`),
    claude([{ type: "text", text: `answer ${i}` }, call(`r${i}`, { code: `return ${i}; // ${"c".repeat(900)}` })], {
      stopReason: "toolUse",
    }),
    result(`r${i}`, `r${i} ${"r".repeat(7_000)} end of r${i}`),
  ]).flat();
  const sent = await askWithHistory(t, [...history, claude("done")]);
  assert.equal(sent.text, "go on");
  assert.ok(bytes(sent.history) + bytes(sent.text) <= AGY_CUTS_AT);
  for (let i = 0; i < 24; i++)
    assert.ok(sent.history.includes(`question ${i}\n`) && sent.history.includes(`answer ${i}\n`), `turn ${i}`);
  assert.match(sent.history, /r23 r{7000} end of r23/, "the newest result is whole");
  assert.match(sent.history, /return 23; \/\/ c{900}/);
  assert.match(sent.history, /r0 r+\n\[\d+ chars elided\]\nr+ end of r0/, "the oldest is clipped");
});

test("a shortened history names a file that holds all of its text", async (t) => {
  const history = Array.from({ length: 90 }, (_, i) => [
    user(`question ${i} ${"q".repeat(2_000)}`),
    claude(`answer ${i}`),
  ]);
  const long = await askWithHistory(t, history.flat());
  assert.doesNotMatch(long.history, /question 0 /);
  assert.match(long.history, /\[earlier history truncated\]/);
  const whole = readFileSync(savedFile(long.history), "utf8");
  for (let i = 0; i < 90; i++)
    assert.ok(whole.includes(`question ${i} `) && whole.includes(`answer ${i}`), `turn ${i}`);
  const short = await askWithHistory(t, [user("one"), claude("two")]);
  assert.doesNotMatch(short.history, /shortened/);
});

test("the newest images of the handed-over history go along, and every other one leaves a note", async (t) => {
  const shots = Array.from({ length: 12 }, (_, i) => user([{ type: "text", text: `shot ${i}` }, image(`shot ${i}`)]));
  const history = [
    ...shots,
    claude([call("p")], { stopReason: "toolUse" }),
    result("p", [image("chart")]),
    claude("seen"),
  ];
  const sent = await askWithHistory(t, history, "and this?", { images: [DOT] });
  assert.deepEqual(
    sent.images,
    [...Array.from({ length: 9 }, (_, i) => `shot ${i + 3}`), "chart", "the prompt's own"],
    "oldest first",
  );
  assert.match(sent.history, /\[user\]\nshot 2\n\[image not sent: only the newest 10, up to 10 MB, go along\]/);
  assert.match(sent.history, /\[user\]\nshot 3\n\[image 1 of the 10 attached to this history\]/);
  assert.match(sent.history, /\[tool result: codemode\]\n\[image 10 of the 10 attached to this history\]/);
  const huge = { type: "image", data: "A".repeat(10_000_004), mimeType: "image/png" };
  const big = await askWithHistory(t, [user([huge]), claude("seen")]);
  assert.deepEqual(big.images, []);
  assert.match(big.history, /\[user\]\n\[image not sent/);
});

test("a prompt too long for AGY keeps its command, its end and a file with all of it", async (t) => {
  const text = `/plan look at this\n${lines(4_000)}\nWhy does the last request fail?`;
  const sent = await askWithHistory(t, [], text);
  assert.ok(bytes(sent.text) <= AGY_CUTS_AT);
  assert.match(sent.text, /^\/plan look at this\nline 0 [^]*Why does the last request fail\?/);
  assert.equal(readFileSync(savedFile(sent.text), "utf8"), text);
});

test("a long prompt and the history share one message", async (t) => {
  const history = Array.from({ length: 60 }, (_, i) => [
    user(`q${i} ${"h".repeat(2_000)}`),
    claude(`a${i} ${"汉".repeat(1_000)}`),
  ]);
  const sent = await askWithHistory(t, history.flat(), `${lines(5_000)}\nWhat now?`);
  assert.ok(bytes(sent.history) + bytes(sent.text) <= AGY_CUTS_AT, `${bytes(sent.history)} + ${bytes(sent.text)}`);
  assert.ok(bytes(sent.history) > 50_000, "the prompt leaves the history a third of the room");
  assert.match(sent.history, /a59 汉/);
  assert.match(sent.text, /What now\?/);
});

test("the conversation Pi wants summarized reaches AGY whole, its instructions last", async (t) => {
  const pi = await PiWithAgy.start(t, {
    history: [user(`FIRST WORDS ${lines(9_000)}`), claude("LAST WORDS"), user("and now?"), claude("kept")],
    piSettings: { compaction: { enabled: false, keepRecentTokens: 1 } },
    scenario: { prompts: [{ updates: [says("THE SUMMARY")] }] },
  });
  const { summary } = await pi.session.compact();
  assert.match(summary, /THE SUMMARY/);
  const [[systemPrompt], { text }] = [pi.agy.systemPrompts, prompt(pi)];
  assert.ok(bytes(text) <= AGY_CUTS_AT);
  assert.ok(bytes(systemPrompt) <= SYSTEM_PROMPT_ARRIVES_AT);
  const [, start] = /<message_start>\n([^]*)\n<\/message_start>$/.exec(systemPrompt);
  const whole = `${start.trimEnd()}\n${text.slice(text.indexOf("\n") + 1)}`;
  assert.match(whole, /FIRST WORDS line 0 /);
  assert.match(whole, /LAST WORDS/);
  for (let i = 0; i < 9_000; i += 500) assert.ok(whole.includes(`line ${i} x`), `line ${i}`);
  assert.equal(whole.match(/line 8999 /g).length, 1, "nothing is repeated between the two parts");
});
