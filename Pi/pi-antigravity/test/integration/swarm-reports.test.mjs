import assert from "node:assert/strict";
import test from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { answer } from "../support/agy-data.mjs";
import { callsOwnTool, says, toolUpdate } from "../support/agy.mjs";
import { prompts, reports, withSwarm } from "../support/swarm.mjs";

const REPORT = [
  says("All workers ", { delayMs: 30 }),
  callsOwnTool("b", "pending", { name: "read_board", title: "Read the board" }),
  toolUpdate("b", "completed"),
  says("finished: 3 files."),
];

test("a Swarm goes on when the user moves to another branch, and its report arrives there", async (t) => {
  const { pi, conversation } = await withSwarm(t, { after: [says("The report.", { delayMs: 700 })] });
  await pi.session.navigateTree(pi.promptEntry("first question").id);
  assert.equal(pi.binding().activeSwarmConvId, conversation);
  assert.match(pi.widget.join(), /Audit/);
  await until(() => reports(pi).length, "the report");
  await pi.ask("and now?");
  const { profile, params } = prompts(pi).at(-1);
  assert.deepEqual([profile, params.sessionId], ["orchestration", conversation]);
});

test("what AGY says between turns becomes one message of its session, and is never sent back to it", async (t) => {
  const { pi } = await withSwarm(t, { after: REPORT });
  await until(() => reports(pi).length, "the report");
  assert.deepEqual(reports(pi), [
    "antigravity-background: [Antigravity background reply]\nAll workers finished: 3 files.\n✓ Read the board",
  ]);
  const { details } = pi.session.messages.at(-1);
  assert.deepEqual(details.tools, [{ name: "read_board", status: "completed", title: "Read the board" }]);
  await pi.ask("test it");
  assert.equal(pi.agy.prompts.at(-1), "test it");
  await pi.use("other/other-model");
  let heard;
  pi.others.appendResponses([(context) => ((heard = JSON.stringify(context.messages)), pi.text("ok"))]);
  await pi.ask("what happened?");
  assert.match(heard, /All workers finished/, "another model reads it");
});

test("a report for a session that is not on the screen waits until the user comes back to it", async (t) => {
  const { pi, conversation } = await withSwarm(t, { after: [says("The report.", { delayMs: 400 })] });
  const file = pi.session.sessionFile;
  await pi.runtime.newSession();
  assert.equal(
    pi.agy.requests("session/close").some(({ sessionId }) => sessionId === conversation),
    false,
    "its workers report there",
  );
  pi.data().write(conversation, answer({ input: 800 }));
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.deepEqual(reports(pi), []);
  await pi.runtime.switchSession(file);
  assert.equal(reports(pi).length, 1);
  assert.equal(pi.session.messages.at(-1).details.usage.input, 800);
});

test("a running Swarm's report arrives after a compaction too, and the summary starts AGY's other conversation", async (t) => {
  const { pi, conversation } = await withSwarm(t, {
    after: [says("The report.", { delayMs: 500 })],
    piSettings: { compaction: { enabled: false, keepRecentTokens: 1 } },
  });
  await pi.session.compact();
  assert.equal(pi.binding().orchSessionId, conversation);
  assert.equal(pi.binding().strictSessionId, undefined);
  await until(() => reports(pi).length, "the report");
  await pi.ask("and now?");
  assert.match(pi.agy.prompts.at(-1), /pi compaction summary[^]*and now\?$/, "the coordinator gets the history anew");
});
