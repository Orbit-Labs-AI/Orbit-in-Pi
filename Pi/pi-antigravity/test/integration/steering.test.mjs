import assert from "node:assert/strict";
import test from "node:test";
import { says } from "../support/agy.mjs";
import { PiWithAgy } from "../support/pi.mjs";
import { DOT } from "../support/transcript.mjs";

/** Starts a run in which AGY goes on for a while after its first words. */
async function whileAgyWrites(t, options = {}) {
  const pi = await PiWithAgy.start(t, {
    scenario: {
      prompts: [{ updates: [says("Part one. ")], hold: true }, { updates: [says("With tabs then.")] }],
    },
    ...options,
  });
  const run = pi.ask("write it");
  await pi.wrote("Part one.");
  return { pi, run };
}

test("what the user says while AGY writes goes into the running turn, and stays in Pi's transcript", async (t) => {
  const { pi, run } = await whileAgyWrites(t);
  await pi.say("use tabs", { images: [DOT] });
  await run;
  const [, steer] = pi.agy.requests("session/prompt");
  assert.deepEqual(
    steer.prompt.map(({ type, text }) => text ?? type),
    ["image", "use tabs"],
  );
  assert.equal(pi.agy.requests("session/cancel").length, 0);
  assert.equal(pi.replies.length, 1, "the same reply goes on");
  assert.equal(pi.answer, "Part one. With tabs then.");
  await pi.noticed("Steered active AGY turn (concurrent-prompt).");
  assert.ok(pi.conversation.includes("antigravity-steer: [Antigravity live steer]\nuse tabs[image]"));
});

test("with steer.mode interrupt, AGY is stopped first, and its answer to the steer stands apart", async (t) => {
  const { pi, run } = await whileAgyWrites(t, { settings: { steer: { mode: "interrupt" } } });
  await pi.say("use tabs");
  await run;
  const order = pi.agy.requests().map(({ method }) => method);
  assert.deepEqual(
    order.filter((method) => method === "session/prompt" || method === "session/cancel"),
    ["session/prompt", "session/cancel", "session/prompt"],
  );
  assert.deepEqual(
    pi.replies[0].content.map(({ text }) => text),
    ["Part one. ", "With tabs then."],
  );
  await pi.noticed("Steered active AGY turn (interrupt-prompt).");
});

test("a steer is not sent to AGY again, but another model reads it in the history", async (t) => {
  const { pi, run } = await whileAgyWrites(t);
  await pi.say("use tabs");
  await run;
  await pi.ask("and now?");
  assert.equal(pi.agy.prompts.at(-1), "and now?");
  await pi.ask("/goal finish it");
  assert.match(pi.agy.prompts.at(-1), /use tabs/, "AGY's other conversation has not heard it");
});

for (const [how, end] of [
  ["because it ended just then", { dies: true }],
  ["because it refused the prompt", { error: { code: -32000, message: "503 overloaded" } }],
])
  test(`a steer that AGY never took, ${how}, goes along with the next prompt, once`, async (t) => {
    const { pi, run } = await whileAgyWrites(t, {
      scenario: {
        prompts: [
          { updates: [says("Part one. ")], hold: true },
          { unstored: true, ...end },
        ],
      },
    });
    await pi.say("use tabs");
    await run;
    assert.equal(pi.replies.at(-1).stopReason, "error");
    await pi.ask("go on");
    assert.equal(pi.agy.prompts.at(-1), "use tabs\n\ngo on");
    await pi.ask("and now?");
    assert.equal(pi.agy.prompts.at(-1), "and now?");
  });

for (const mode of ["concurrent", "interrupt"])
  test(`while AGY waits for Pi's tool, a steer goes along with the result, once (${mode})`, async (t) => {
    const steer = (api) =>
      api.on("tool_call", async ({ toolName }) => {
        if (toolName === "codemode") await pi.say("skip the slow test", { images: [DOT] });
      });
    const call = { name: "codemode", arguments: { code: "return 'tool output'" } };
    const pi = await PiWithAgy.start(t, {
      extensions: [steer],
      settings: { steer: { mode } },
      scenario: { prompts: [{ callTools: [call], updates: [says("Done.")] }] },
    });
    await pi.ask("run it");
    assert.equal(pi.agy.requests("session/prompt").length, 1, "a second prompt would end the turn under the call");
    assert.equal(pi.agy.requests("session/cancel").length, 0);
    assert.match(
      pi.answer,
      /tool output[^]*USER STEERING MESSAGE[^]*skip the slow test[^]*1 user-attached image[^]*Done\./,
    );
    assert.equal(pi.answer.match(/skip the slow test/g).length, 1);
  });

for (const chip of ["[PDF #1]", "[Reply #1]", "[Reply#2]"])
  test(`a steer with ${chip} waits for Pi to attach what it stands for`, async (t) => {
    const { pi, run } = await whileAgyWrites(t);
    try {
      await pi.say("look at " + chip);
      assert.equal(pi.agy.requests("session/prompt").length, 1);
      assert.equal(pi.session.pendingMessageCount, 1);
    } finally {
      await pi.session.abort();
      await run;
    }
  });
