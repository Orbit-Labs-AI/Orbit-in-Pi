import assert from "node:assert/strict";
import test from "node:test";
import { stripVTControlCharacters } from "node:util";
import { plainTheme, recordingContext, recordingPi } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { registerDrawing } from "../../src/transcript/registration.ts";
import { ActivityWidget } from "../../src/transcript/widget.ts";

async function drawing() {
  const messages = new Map();
  const { pi, emit, renderers } = recordingPi({
    registerMessageRenderer: (type, render) => messages.set(type, render),
  });
  await registerDrawing(pi);
  await emit("session_start", {}, recordingContext("/project").ctx);
  const theme = {
    ...plainTheme,
    fg: (_color, text) => {
      assert.doesNotMatch(text, /\n/, "each line gets its own color");
      assert.doesNotMatch(text, /\x1b\[8m/, "stored control characters do not reach the theme");
      return text;
    },
  };
  const draw = (render, data, expanded) =>
    render(data, { expanded }, theme)
      .render(300)
      .map((line) => stripVTControlCharacters(line).trimEnd())
      .join("\n");
  return {
    card: (data, expanded = false) => draw(renderers.get("antigravity-event"), { data }, expanded),
    steer: (data, expanded) => draw(messages.get("antigravity-steer"), data, expanded),
    oldSteer: (data) => draw(renderers.get("antigravity-steer"), { data }, false),
  };
}

test("a tool card names the subagent and its task, the command and the reason it failed only once", async () => {
  const { card } = await drawing();
  const tool = (data) => card({ kind: "tool_call", status: "completed", ...data });
  const args = { Role: "Checker", TypeName: "Investigator", Prompt: "**Task**: Count the lines.\nChange nothing." };
  assert.equal(tool({ name: "invoke_subagent", args }), "✓ ⚡ invoke_subagent Checker: Count the lines.");
  const command = { name: "run_command", args: { CommandLine: "wc -l mid.txt", toolSummary: "Count" } };
  assert.equal(tool(command), "✓ run_command $ wc -l mid.txt");
  assert.equal(
    tool({ ...command, status: "failed", output: "user denied\nwc -l mid.txt" }),
    "✗ run_command $ wc -l mid.txt — user denied",
  );
  assert.equal(tool({ name: "test", status: "failed", output: "boom" }), "✗ test boom");
});

test("expanded tool cards show the edits and artifact, limit output and strip escapes in old entries", async () => {
  const { card } = await drawing();
  const shown = card(
    {
      kind: "tool_call",
      name: "edit_file",
      status: "completed",
      args: { path: "a.ts", nested: { text: "value" } },
      allDiffs: [
        { path: "a.ts", oldText: "before", newText: "after" },
        { path: "b.ts", oldText: "old", newText: "new" },
      ],
      artifactMeta: { path: "/brain/plan.md", requestFeedback: true, summary: "Plan" },
      output: "line\n".repeat(125) + "overflow",
    },
    true,
  );
  assert.match(shown, /📋 edit_file \[artifact\] \(\/artifact\)/);
  assert.match(shown, /Open: \/agy artifact \/brain\/plan\.md/);
  assert.match(shown, /- before[^]*\+ new/);
  assert.match(shown, /… \(\+6 lines\)/);
  assert.doesNotMatch(shown, /overflow/);
  const old = card({ kind: "tool_call", name: "run_command", args: { CommandLine: "ls\x1b[8m; echo visible" } }, true);
  assert.match(old, /ls; echo visible/);
  assert.doesNotMatch(old, /\\u001b|\[8m/);
});

test("plans expand into steps, and steers keep images but hide the transcript prefix", async () => {
  const { card, steer, oldSteer } = await drawing();
  const planEntries = [
    { content: "Audit", status: "completed" },
    { content: "Build", status: "in_progress" },
  ];
  assert.match(card({ kind: "plan", planEntries }, true), /1\/2 completed[^]*\[✓\] Audit[^]*\[▶\] Build/);
  const text = "x".repeat(180);
  const message = { content: [{ type: "text", text: `[Antigravity live steer]\n${text}` }, { type: "image" }] };
  assert.match(steer(message, false), /\[\+1 image\]/);
  assert.doesNotMatch(steer(message, false), /live steer|x{180}/);
  assert.ok(steer(message, true).includes(text));
  assert.match(oldSteer({ text: "[Antigravity live steer]\nhello" }), /\(live\) hello$/);
});

test("a repeated tool update counts once above the editor, where silence ends with the tools", () => {
  const { ctx } = recordingContext("/project");
  const draws = [];
  ctx.ui.setWidget = (name, lines, options) => draws.push({ name, lines, placement: options.placement });
  ctx.ui.setFooter = () => assert.fail("the footer belongs to Pi");
  const widget = new ActivityWidget(ctx);
  widget.toolStarted("one", "ask_question");
  widget.toolStarted("one", "ask_question");
  assert.deepEqual(draws, [
    { name: "antigravity-activity", lines: ["⚙ AGY native: ask_question…"], placement: "aboveEditor" },
  ]);
  widget.toolEnded("one");
  assert.equal(draws.at(-1).lines, undefined);
  widget.showSilence({ elapsedMs: 8200, modelId: "neon", phase: "thinking" });
  assert.match(draws.at(-1).lines[0], /thinking \/ generating \(neon · 8s\)/);
  widget.showSilence({ elapsedMs: 5000, modelId: "neon", phase: "generating" });
  assert.match(draws.at(-1).lines[0], /AGY generating \(neon · 5s\)/);
  widget.clearTools();
  assert.equal(draws.at(-1).lines, undefined);
});
