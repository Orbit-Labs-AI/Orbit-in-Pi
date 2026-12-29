import assert from "node:assert/strict";
import test from "node:test";
import { PiWithAgy } from "../support/pi.mjs";

const SKILL = { name: "probe-skill", input: { hint: "<file>" }, description: "Checks what a probe found." };
const OFFERED = [
  "goal",
  "plan",
  "usage",
  SKILL,
  { ...SKILL, description: "The same, in a plugin." },
  "Upper_Case.skill",
];
const offers = (orchestration, more = {}) => ({ scenario: { commands: { orchestration }, ...more } });

const prompts = (pi) => pi.agy.requests().filter(({ method }) => method === "session/prompt");
const opened = (pi) =>
  pi.agy.requests().filter(({ method, profile }) => method === "session/new" && profile !== "strict");
const completes = (pi, prefix) => pi.session.extensionRunner.getCommand("agy").getArgumentCompletions(prefix);

test("a command AGY does not offer costs no turn, and the user reads what it offers instead", async (t) => {
  const pi = await PiWithAgy.start(t, offers(OFFERED));
  await pi.ask("/teamwork build it");
  assert.equal(pi.replies.at(-1).errorMessage, "AGY does not offer /teamwork here, so nothing was sent.");
  assert.match(pi.events.at(-1).text, /^It offers: goal, plan, probe-skill, Upper_Case\.skill, usage\./);
  assert.deepEqual(prompts(pi), []);
  await pi.agy.asked("session/close");
  await pi.ask("/goal build it");
  assert.equal(pi.agy.prompts.at(-1).split("\n").at(-1), "/goal build it");
  await pi.session.prompt("/agy boost more");
  assert.match(pi.ui.text, /does not offer \/boost here, so nothing was sent\.\nIt offers: goal, /);
  assert.equal(prompts(pi).length, 1, "with the conversation open it is not even a message");
  assert.equal(pi.conversation.at(-1), "assistant: ok");
});

for (const [name, commands, extra] of [
  ["a list that is late is waited for", OFFERED, { listDelayMs: 400 }],
  ["a command goes out when AGY lists nothing at all", null, {}],
])
  test(name, async (t) => {
    const pi = await PiWithAgy.start(t, offers(commands, extra));
    await pi.ask("/goal build it");
    assert.deepEqual(pi.agy.prompts, ["/goal build it"]);
    if (!commands) return;
    await pi.runtime.newSession();
    await pi.ask("/boost build it");
    assert.equal(prompts(pi).length, 1);
  });

test("/agy run starts anything AGY offers, also as the first thing in a session and with more than one line", async (t) => {
  const pi = await PiWithAgy.start(t, offers(OFFERED));
  await pi.session.prompt("/agy run probe-skill look here\nand there");
  await pi.asked("session/prompt");
  await pi.session.waitForIdle();
  await pi.session.prompt("/agy run /Upper_Case.skill");
  await pi.asked("session/prompt", 2);
  await pi.session.waitForIdle();
  assert.deepEqual(
    prompts(pi).map(({ profile, params }) => [profile, params.prompt.at(-1).text]),
    [
      ["orchestration", "/probe-skill look here\nand there"],
      ["orchestration", "/Upper_Case.skill"],
    ],
  );
  assert.ok(
    pi.promptEntry("/agy run probe-skill look here\nand there"),
    "sent again from /tree, it is a command again",
  );
  await pi.session.prompt("/agy run unknown-skill");
  assert.match(pi.ui.text, /does not offer \/unknown-skill here/);
  assert.equal(prompts(pi).length, 2);
});

test("/agy run completes what AGY offers here, each name once, and asks AGY only the first time", async (t) => {
  const pi = await PiWithAgy.start(t, offers(OFFERED));
  const all = await completes(pi, "run ");
  assert.deepEqual(
    all.map(({ label }) => label),
    ["goal", "plan", "probe-skill", "Upper_Case.skill", "usage"],
  );
  assert.deepEqual(await completes(pi, "run pro"), [
    { value: "run probe-skill", label: "probe-skill", description: `<file> · ${SKILL.description}` },
  ]);
  assert.equal(await completes(pi, "run probe-skill "), null);
  assert.equal(opened(pi).length, 1);
  await pi.agy.asked("session/close");
  assert.deepEqual(prompts(pi), []);
});

test("overlapping completions share a single conversation, even while the list is still on its way", async (t) => {
  const pi = await PiWithAgy.start(t, offers(OFFERED, { listDelayMs: 120 }));
  const results = await Promise.all(["p", "pr", "pro"].map((prefix) => completes(pi, `run ${prefix}`)));
  assert.deepEqual(
    results.map((items) => items.map(({ label }) => label)),
    [["plan", "probe-skill"], ["probe-skill"], ["probe-skill"]],
  );
  assert.equal(opened(pi).length, 1);
  await pi.agy.asked("session/close");
  assert.deepEqual(prompts(pi), []);
});

test("the conversation's own commands win over those of a side question in the same folder", async (t) => {
  const listed = (name) => ({ sessionUpdate: "available_commands_update", availableCommands: [{ name }] });
  const pi = await PiWithAgy.start(
    t,
    offers(["goal"], {
      prompts: [
        { updates: [listed("in-the-main-conversation"), { text: "ok" }] },
        { updates: [listed("only-in-the-fork"), { text: "aside" }] },
      ],
    }),
  );
  await pi.ask("/goal ship");
  await pi.session.prompt("/agy btw why?");
  assert.deepEqual(
    (await completes(pi, "run ")).map(({ label }) => label),
    ["in-the-main-conversation"],
  );
});

test("a skill whose name is also a property of an object still reaches AGY", async (t) => {
  const pi = await PiWithAgy.start(t, offers(["constructor"]));
  await pi.session.prompt("/agy run constructor build");
  await pi.asked("session/prompt");
  await pi.session.waitForIdle();
  assert.deepEqual(pi.agy.prompts, ["/constructor build"]);
});

test("on another model, AGY is asked on the first account that is signed in", async (t) => {
  const accounts = ["antigravity-1", "antigravity-2"];
  const pi = await PiWithAgy.start(t, {
    ...offers(OFFERED),
    model: "other/other-model",
    accounts,
    signIns: ["antigravity-2"],
  });
  assert.equal((await completes(pi, "run pro")).length, 1);
  assert.deepEqual(new Set(pi.agy.processes.map(({ home }) => home)), new Set([pi.accountHome("antigravity-2")]));
});

test("/agy commands lists them with AGY's words, and the one that is picked waits in the input field for its task", async (t) => {
  const pick = (panel) => {
    assert.match(panel.rows().join("\n"), /1\/5[^]*probe-skill +<file> · Checks what a probe found\./);
    panel.press("p", "r", "o", "\r");
  };
  const pi = await PiWithAgy.start(t, { ...offers(OFFERED), answers: { panel: pick } });
  for (const text of ["/agy commands", "/agy run", "/agy skills"]) {
    pi.ui.editor = "";
    await pi.session.prompt(text);
    assert.equal(pi.ui.editor, "/agy run probe-skill ", text);
  }
  assert.deepEqual(prompts(pi), []);
});

test("run sends AGY's usage and compact commands, not their local namesakes", async (t) => {
  const pi = await PiWithAgy.start(t, offers(["usage", "compact", "goal"]));
  await pi.ask("remember my request");
  for (const [index, name] of ["usage", "goal ship", "compact"].entries()) {
    await pi.session.prompt(`/agy run ${name}`);
    await pi.asked("session/prompt", index + 2);
    await pi.session.waitForIdle();
  }
  const [, usage, goal, compact] = pi.agy.requests("session/prompt");
  assert.deepEqual(usage.prompt, [{ type: "text", text: "/usage" }]);
  assert.equal(goal.prompt.at(-1).text, "/goal ship");
  assert.match(pi.agy.prompts[2], /remember my request/, "the report did not consume the history");
  assert.equal(compact.prompt.at(-1).text, "/compact");
  assert.equal(compact.sessionId, usage.sessionId);
});
