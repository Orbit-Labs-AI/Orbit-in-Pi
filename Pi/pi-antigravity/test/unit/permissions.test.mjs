import assert from "node:assert/strict";
import test from "node:test";
import { recordingContext } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { PermissionGate } from "../../src/dialogs/permissions.ts";
import { ActiveSession } from "../../src/sessions/active.ts";
import { dialogs } from "../support/dialogs.mjs";

test("an answer to a permission dialog from the previous session grants nothing", async (t) => {
  const active = new ActiveSession();
  const gate = new PermissionGate(active);
  const next = recordingContext("/project", { sessionManager: { getSessionId: () => "new-session" } });
  const first = recordingContext("/project");
  first.ctx.ui.custom = dialogs(t, [
    (screen) => {
      active.attach(next.ctx);
      screen.press("1");
    },
  ]).custom;
  active.attach(first.ctx);
  const answer = await gate.answer({
    toolCall: { name: "run_command", kind: "execute" },
    options: [{ optionId: "yes", kind: "allow_once", name: "Allow" }],
  });
  assert.equal(active.id, "new-session");
  assert.equal(answer, undefined);
});

test("a bridge call prefers a single approval even when always comes first", async () => {
  const gate = new PermissionGate(new ActiveSession());
  const toolCall = { name: "call_mcp_tool", args: { serverName: "pi-bridge-2" } };
  const options = [
    { optionId: "always", kind: "allow_always" },
    { optionId: "once", kind: "allow_once" },
  ];
  assert.equal(await gate.answer({ toolCall, options }), "once");
  assert.equal(await gate.answer({ toolCall, options: [{ optionId: "no", kind: "reject_once" }] }), undefined);
});

test("always-proceed approves non-plan requests without a dialog, respects plan mode, and obeys live mode changes", async (t) => {
  const active = new ActiveSession();
  const { custom, shown } = dialogs(t, [["escape"], ["escape"]]);
  const rec = recordingContext("/project");
  rec.ctx.ui.custom = custom;
  active.attach(rec.ctx);
  let mode = "always-proceed";
  const gate = new PermissionGate(active, { get: () => mode });
  const options = [
    { optionId: "once", kind: "allow_once", name: "Allow once" },
    { optionId: "always", kind: "allow_always", name: "Allow always" },
    { optionId: "no", kind: "reject_once", name: "Reject" },
  ];
  const shell = {
    toolCall: { name: "run_command", kind: "execute", args: { CommandLine: "rm -rf /tmp/x" } },
    autoReview: { decision: "escalated", mode: "auto", trigger: { type: "guard" } },
    options,
  };
  assert.equal(
    await gate.answer(shell, { mode: "always-proceed", source: "AGY", signal: new AbortController().signal }),
    "once",
  );
  assert.equal(
    await gate.answer(
      { ...shell, options: options.slice(1) },
      { mode: "auto", source: "AGY", signal: new AbortController().signal },
    ),
    undefined,
    "never grants a remembered permission automatically",
  );
  assert.equal(shown.length, 0);
  assert.equal(
    await gate.answer(shell, { mode: "plan", source: "AGY", signal: new AbortController().signal }),
    undefined,
  );
  assert.equal(shown.length, 1);
  mode = "default";
  assert.equal(
    await gate.answer(shell, { mode: "always-proceed", source: "AGY", signal: new AbortController().signal }),
    undefined,
  );
  assert.equal(shown.length, 2);
});
