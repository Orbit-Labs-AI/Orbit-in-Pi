import assert from "node:assert/strict";
import test from "node:test";
import { recordingContext } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { ActivityWidget } from "../../src/transcript/widget.ts";
import { drawing } from "../support/cards.mjs";

test("a tool card names who made the call, the subagent and its task, the command and the reason it failed only once", async () => {
  const { card } = await drawing();
  const tool = (data) => card({ kind: "tool_call", status: "completed", ...data }).text;
  const args = { Role: "Checker", TypeName: "Investigator", Prompt: "**Task**: Count the lines.\nChange nothing." };
  assert.equal(tool({ name: "invoke_subagent", args }), "✓ AGY  invoke_subagent Checker: Count the lines.");
  const command = { name: "run_command", args: { CommandLine: "wc -l mid.txt", toolSummary: "Count" } };
  assert.equal(tool({ ...command, from: { name: "coordinator" } }), "✓ coordinator  run_command $ wc -l mid.txt");
  assert.equal(
    tool({ ...command, status: "failed", output: "user denied\nwc -l mid.txt" }),
    "✗ AGY  run_command $ wc -l mid.txt — user denied",
  );
  assert.equal(tool({ name: "test", status: "failed", output: "boom" }), "✗ AGY  test boom");
});

test("expanded tool cards show the edits, the artifact and all of the output, and strip escapes in old entries", async () => {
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
    { expanded: true },
  ).text;
  assert.match(shown, /✓ AGY {2}edit_file \[artifact\] \(\/artifact\)/);
  assert.match(shown, /Open: \/agy artifact \/brain\/plan\.md/);
  assert.match(shown, /- before[^]*\+ new/);
  assert.match(shown, /overflow$/);
  const old = card(
    { kind: "tool_call", name: "run_command", args: { CommandLine: "ls\x1b[8m; echo visible" } },
    { expanded: true },
  ).text;
  assert.match(old, /ls; echo visible/);
  assert.doesNotMatch(old, /\\u001b|\[8m/);
});

test("plans expand into steps, and steers keep images but hide the transcript prefix", async () => {
  const { card, steer, oldSteer } = await drawing();
  const planEntries = [
    { content: "Audit", status: "completed" },
    { content: "Build", status: "in_progress" },
  ];
  assert.match(
    card({ kind: "plan", planEntries }, { expanded: true }).text,
    /AGY {2}plan 1\/2 completed[^]*✓ Audit[^]*▶ Build/,
  );
  const text = Array.from({ length: 9 }, (_, line) => `Point ${line}.\n`).join("\n");
  const message = { content: [{ type: "text", text: `[Antigravity live steer]\n${text}` }, { type: "image" }] };
  assert.match(steer(message).text, /^▸ you → AGY {2}while it works · \+1 image\n {3}Point 0\./);
  assert.doesNotMatch(steer(message).text, /live steer|Point 8/);
  assert.match(steer(message, { expanded: true }).text, /Point 8\./);
  assert.match(oldSteer({ text: "[Antigravity live steer]\nhello" }).text, /^▸ you → AGY[^]*hello$/);
});

test("a repeated tool update counts once above the editor, where silence ends with the tools", () => {
  const { ctx } = recordingContext("/project", { mode: "rpc" });
  const draws = [];
  ctx.ui.setWidget = (name, lines, options) => draws.push({ name, lines, placement: options.placement });
  ctx.ui.setFooter = () => assert.fail("the footer belongs to Pi");
  const widget = new ActivityWidget({ ui: ctx.ui, context: ctx }, () => undefined);
  widget.toolStarted("one", "ask_question");
  widget.toolStarted("one", "ask_question");
  assert.deepEqual(draws, [{ name: "antigravity-activity", lines: ["… AGY ask_question"], placement: "aboveEditor" }]);
  widget.toolEnded("one");
  assert.equal(draws.at(-1).lines, undefined);
  widget.showSilence({ elapsedMs: 8200, modelId: "neon", phase: "thinking" });
  assert.match(draws.at(-1).lines[0], /thinking \/ generating \(neon · 8s\)/);
  widget.showSilence({ elapsedMs: 5000, modelId: "neon", phase: "generating" });
  assert.match(draws.at(-1).lines[0], /AGY generating \(neon · 5s\)/);
  widget.clearTools();
  assert.equal(draws.at(-1).lines, undefined);
});
