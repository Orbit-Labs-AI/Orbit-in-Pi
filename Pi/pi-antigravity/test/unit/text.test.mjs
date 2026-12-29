import assert from "node:assert/strict";
import test from "node:test";
import { displaySafe } from "../../src/text/display.ts";
import { scrubPiSystemPrompt } from "../../src/text/pi-prompt.ts";
import { plainAgyLine, plainAgyMessage } from "../../src/text/plain.ts";
import { redactSecrets } from "../../src/text/redact.ts";

test("AGY's text reaches Pi without terminal control, and a huge output as its head and tail", () => {
  assert.equal(plainAgyLine("Title\x1b]0;pwned\x07\nsecond"), "Title second");
  assert.equal(plainAgyLine("x".repeat(300)).length, 200);
  const event = displaySafe({
    kind: "tool_call",
    args: { CommandLine: "clear\x1b[2J" },
    output: `BEGIN${"x".repeat(5_000_000)}END`,
    block: { type: "image", mimeType: "image/png", data: "A".repeat(40_000) },
  });
  assert.equal(event.args.CommandLine, "clear");
  assert.ok(event.output.length < 17 * 1024);
  assert.match(event.output, /^BEGIN[^]*characters not kept[^]*END$/);
  assert.deepEqual(event.block, { type: "image", mimeType: "image/png", bytes: 30_000 }, "of a picture its size");
});

test("one event keeps at most 128 KB of text in all, wherever it stands", () => {
  const kept = displaySafe({
    raw: { entries: Array.from({ length: 100 }, (_, i) => ({ content: `${i}:${"y".repeat(10_000)}` })) },
  });
  assert.ok(JSON.stringify(kept).length < 160 * 1024);
  assert.ok(kept.raw.entries[0].content.startsWith("0:"));
  assert.equal(kept.raw.entries.at(-1).content, "[…]");
});

test("what is nested deeper than eight levels is dropped, never kept as it came", () => {
  let nested = "secret \x1b]52;c;ZXZpbA==\x07";
  for (let depth = 0; depth < 12; depth++) nested = { nested };
  assert.doesNotMatch(JSON.stringify(displaySafe(nested)), /\]52;|secret/);
});

test("tokens and keys never stand in what is shown or logged", () => {
  const secrets = [
    "Bearer abcdefgh12345678",
    "x-bridge-token: 0123456789abcdef",
    "ya29.a0AbCdEfGhIjKl",
    `AIza${"b".repeat(30)}`,
    `sk-ant-${"c".repeat(20)}`,
  ];
  for (const secret of secrets) {
    const shown = redactSecrets(`error: ${secret} refused`);
    assert.match(shown, /REDACTED/, secret);
    assert.equal(shown.includes(secret.split(/[ :]/).at(-1)), false, secret);
  }
});

test("a message an early release stored with escape sequences is drawn without them, its picture untouched", () => {
  const image = { type: "image", data: "\x1b", mimeType: "image/png" };
  const message = {
    content: [{ type: "text", text: "rm \x1b[8m-rf /\x1b[0m" }, image],
    details: { via: "\x1b[2Jlive" },
  };
  assert.deepEqual(plainAgyMessage(message), {
    content: [{ type: "text", text: "rm -rf /" }, image],
    details: { via: "live" },
  });
});

test("of Pi's prompt one phrase is reworded and one line left out, which Google's server refuses, and nothing else", () => {
  const prompt = [
    "You are an expert coding assistant operating inside pi, a coding agent harness. You help users.",
    "- Always read pi .md files completely",
    "- When asked about: extensions (docs/extensions.md, examples/extensions/), themes (docs/themes.md)",
    "<codemode>Runs inside  Pi, a coding agent harness</codemode>",
  ];
  assert.deepEqual(scrubPiSystemPrompt(prompt.join("\n")).split("\n"), [
    "You are an expert coding assistant operating inside the pi coding agent harness. You help users.",
    prompt[1],
    "<codemode>Runs inside the pi coding agent harness</codemode>",
  ]);
  const other = "You review code.\nSay when asked about: extensions (docs/x)";
  assert.equal(scrubPiSystemPrompt(other), other);
});
