import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import test from "node:test";
import { BACKGROUND_TRANSCRIPT_PREFIX } from "../../src/entries.ts";
import { buildDigest, hasUnsyncedHistory, MAX_DIGEST_BYTES } from "../../src/history/digest.ts";
import { fitMessage, MAX_MESSAGE_BYTES, splitLongRequest } from "../../src/history/limits.ts";
import {
  isBacklogUserText,
  steeredInputs,
  trailingToolResults,
  trailingUserInputs,
} from "../../src/history/messages.ts";
import { ORPHANED_RESULTS, resultsPrompt } from "../../src/history/prompt-blocks.ts";
import { call, image, reply, result, user } from "../support/transcript.mjs";

/** Where AGY 1.6.1 cuts the text of one message, whatever the model. */
const AGY_CUTS_AT = 191_400;
/** The largest system prompt seen to arrive whole. */
const SYSTEM_PROMPT_ARRIVES_AT = 920_000;

const bytes = (text) => Buffer.byteLength(text);
const texts = ({ inputs }) => inputs.map(({ text }) => text);
const background = user(`${BACKGROUND_TRANSCRIPT_PREFIX}\nAll workers finished: 3 files changed.`);

test("a reply AGY wrote between turns is never sent back to it, and is no history it is missing", () => {
  const swarm = user("/swarm refactor");
  assert.deepEqual(texts(trailingUserInputs([swarm, background], 1)), []);
  assert.deepEqual(texts(trailingUserInputs([swarm, background, user("now test it")], 1)), ["now test it"]);
  assert.equal(hasUnsyncedHistory([swarm, background], 1, 2, "antigravity-1"), false);
  assert.match(
    buildDigest([swarm, background], { end: 2 }).text,
    /\[assistant \(antigravity, between turns\)\]\nAll workers finished/,
    "another model reads it as AGY's answer",
  );
});

test("the tool results a transcript ends with are those after the last other message", () => {
  const messages = [
    user("inspect repo"),
    reply([call("c1"), call("c2", {}, "read")]),
    result("c1", "first output"),
    result("c2", [{ type: "text", text: "second output" }, image("chart")], { toolName: "read", isError: true }),
  ];
  const { runStart, results } = trailingToolResults(messages);
  assert.equal(runStart, 2);
  assert.deepEqual(
    results.map(({ toolCallId, toolName, isError, content }) => [toolCallId, toolName, isError, content.length]),
    [
      ["c1", "codemode", false, 1],
      ["c2", "read", true, 2],
    ],
  );
  const steered = [...messages, user("steer note")];
  assert.deepEqual(trailingToolResults(steered), { runStart: steered.length, results: [] });
  assert.equal(trailingToolResults(steered, 4).results.length, 2);
});

test("tool results sent as a message keep what they are, their errors and their images", () => {
  const outcome = (toolName, content, isError = false) => ({ toolCallId: toolName, toolName, content, isError });
  const { text, images } = resultsPrompt(
    [
      outcome("codemode", [{ type: "text", text: "the tree" }, image("chart")]),
      outcome("bash", [{ type: "text", text: "exit 1" }], true),
      outcome("read", [image("photo")]),
    ],
    ORPHANED_RESULTS,
  );
  assert.equal(
    text,
    [
      ORPHANED_RESULTS,
      "[tool result: codemode]\nthe tree",
      "[tool result: bash (error)]\nexit 1",
      "[tool result: read]\n[image attached]",
    ].join("\n\n"),
  );
  assert.deepEqual(images, [image("chart"), image("photo")]);
});

test("a tool result too long for one message arrives as head and tail with the path of a file that holds all of it", (t) => {
  const whole = `HEAD-${"x".repeat(60_000)}-TAIL`;
  const { text } = resultsPrompt(
    [{ toolCallId: "c", toolName: "codemode", content: [{ type: "text", text: whole }], isError: false }],
    ORPHANED_RESULTS,
  );
  const [, file] = /saved to: (\S+\.txt)/.exec(text);
  t.after(() => rmSync(file, { force: true }));
  assert.ok(text.length <= 49_000);
  assert.match(text, /HEAD-x+[^]*x+-TAIL/);
  assert.equal(readFileSync(file, "utf8"), whole);
});

test("talk about a summary or a shell command never hides the earlier history or steering", () => {
  const said = [
    "important earlier instruction",
    "Explain 'compacted into the following summary'",
    "Ran `npm test` and got a warning",
    "The following is a summary of a branch we edited",
  ];
  const messages = said.map(user);
  assert.deepEqual(texts(trailingUserInputs(messages)), said);
  assert.deepEqual(
    steeredInputs([reply("ok"), ...messages.slice(1)]).map(({ text }) => text),
    said.slice(1),
  );
  assert.match(buildDigest(messages, { end: 4 }).text, /important earlier instruction/);
  assert.equal(isBacklogUserText("Ran `test`\n(no output)"), true);
  assert.equal(isBacklogUserText("Ran `test`\n```\nlog\n```"), true);
  assert.equal(
    isBacklogUserText(
      "The conversation history before this point was compacted into the following summary:\n\n<summary>\nKeep this\n</summary>",
    ),
    true,
  );
});

test("a message AGY takes whole is not changed", () => {
  const text = "汉".repeat(Math.floor(MAX_MESSAGE_BYTES / 3));
  assert.equal(fitMessage(text), text);
  assert.equal(splitLongRequest(text), undefined);
});

test("a request longer than message and system prompt together keeps its newest part and says what is missing", () => {
  const lines = Array.from({ length: 20_000 }, (_, i) => `line ${i} ${"x".repeat(60)}`).join("\n");
  const { systemPart, message } = splitLongRequest(`${lines}\nInstructions.`);
  assert.ok(bytes(systemPart) <= SYSTEM_PROMPT_ARRIVES_AT);
  assert.ok(bytes(message) <= AGY_CUTS_AT);
  assert.match(systemPart, /line 0 [^]*\[\d+ bytes left out here\]/);
  assert.match(message, /Instructions\.$/);
});

test("the digest stays within its limit in bytes, whatever its characters are", () => {
  for (const char of ["x", "汉", "🚀"]) {
    const messages = Array.from({ length: 50 }, (_, i) => user(`${i} ${char.repeat(4_000)}`));
    for (const maxBytes of [1_000, 40_000, MAX_DIGEST_BYTES]) {
      const { text } = buildDigest(messages, { end: 50, maxBytes });
      assert.ok(bytes(text) <= maxBytes + 200, `${char} ${maxBytes}: ${bytes(text)}`);
      assert.equal(text.includes("\uFFFD"), false);
      assert.match(text, /\[earlier history truncated\]/);
    }
  }
});

test("an entry that does not fit is cut in its middle, so that its end tells what came of it", () => {
  const answer = `START ${"word ".repeat(4_000)}THE CONCLUSION`;
  const { text } = buildDigest([user("/boost audit"), reply(answer, { provider: "other" })], {
    end: 2,
    maxBytes: 2_000,
  });
  const [, head, tail] = /START ([^]*)\n…\[clipped\]…\n([^]*)THE CONCLUSION/.exec(text);
  assert.ok(tail.length > head.length * 1.3, `${head.length} characters of the start, ${tail.length} of the end`);
});
