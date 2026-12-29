import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readLines } from "../../../../scripts/pi/testkit/files.mjs";
import { textOf } from "../../../../scripts/pi/testkit/model.mjs";
import { FakeRex } from "../../../../scripts/pi/testkit/rex.mjs";
import { Terminal, TERMINAL_PLATFORM } from "../../../../scripts/pi/testkit/terminal.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { piInRex, richPi } from "../support/pi.mjs";
import { ANSWER, ANSWERED, drag, press, withKeys } from "../support/replies.mjs";

const tty = { skip: !TERMINAL_PLATFORM };
const said = (request) => textOf(request.messages.findLast(({ role }) => role === "user"));
/** Answers that have not arrived yet. */
const letters = (pi) => readdirSync(join(pi.agentDir, "pi-rich-content", "letters"));
/** Starts what Rex was told to open beside the chat, in a terminal of its own. */
function paneOf(t, pi, rex) {
  const [{ command, cwd, env }] = Object.values(rex().state.programs);
  return Terminal.start(t, { command, cwd, env: { ...pi.env, ...env } });
}
async function askAside(t, options) {
  const { pi, rex } = await piInRex(t, { files: withKeys, respond, ...options });
  const ui = pi.terminal(t, { columns: 100, rows: 40, session: "main" });
  await ui.see("Fixture ready");
  ui.send("Explain");
  await ui.see(ANSWERED);
  drag(ui, "better", "average one");
  press(ui, "aside");
  await until(
    () => rex().picture === "pi | aside",
    () => rex().picture,
  );
  return { pi, rex, ui };
}
/** The model answers what it is asked last, whoever asks. */
const respond = ({ messages }) => {
  const asked = said({ messages });
  if (asked.startsWith("Explain")) return ANSWER;
  return asked.includes("Over what?") ? "Over the **policy**.\n\nNothing else." : "Understood.";
};

test(
  "without panes a side conversation runs over the chat, knows it, changes nothing in it and hands its answer back",
  tty,
  async (t) => {
    const pi = await richPi(t, { files: withKeys, respond });
    const ui = pi.terminal(t, { columns: 100, rows: 40, session: "main" });
    await ui.see("Fixture ready");
    ui.send("Explain");
    await ui.see(ANSWERED);
    ui.type("My draft");
    drag(ui, "better", "average one");
    await ui.see("Ask aside");
    ui.clickOn("Ask aside");
    await ui.see("Side conversation · ⌃⇧Q takes its answer to the main chat");
    await ui.see(/^\[Reply #1\]$/m);
    assert.match(ui.screen, /The end\./, "it knows the chat");
    assert.doesNotMatch(ui.screen, /My draft/);
    press(ui, "aside");
    await ui.see(/^\[Reply #1\]$/m);
    ui.send("Over what?");
    await ui.see(/Nothing else\.[^]*↓40/, "the answer is complete");
    drag(ui, "Over the", "policy");
    await ui.see("Reply ⌃⇧R │ Send back ⌃⇧Q");
    press(ui, "aside");
    await ui.see(/^My draft \[Reply #1\]$/m, "the answer waits at the draft");
    assert.doesNotMatch(ui.screen, /Over what\?/);
    ui.send("Say it like this.");
    await ui.see("Understood.");
    const [first, aside, back] = pi.model.requests;
    assert.deepEqual(
      aside.messages.slice(0, first.messages.length),
      first.messages,
      "the same beginning, as a cache needs it",
    );
    assert.deepEqual(aside.tools, first.tools);
    assert.match(
      said(aside),
      /^\[Reply #1\] Over what\?\n\n\[Reply #1\] to your answer:\n\n> better an action is than the average one\n\n\[This is a side conversation\./,
    );
    assert.equal(
      said(back),
      "My draft [Reply #1] Say it like this.\n\n[Reply #1] to what you answered in a side conversation:\n\n> Over the policy",
    );
    assert.equal(back.messages.length, first.messages.length + 2, "the chat has no trace of the side conversation");
    const saved = readdirSync(join(pi.root, "sessions")).map((name) => readLines(join(pi.root, "sessions", name)));
    assert.equal(saved.length, 1, "it is a session of its own");
    assert.equal(saved[0][0].parentSession, pi.sessionFile("main"));
    assert.ok(saved[0].some(({ name }) => name === "Aside: better an action is than the average one"));
    await ui.exit();
    assert.deepEqual(letters(pi), [], "nothing is left behind");
  },
);

test(
  "in Rex a side conversation knows the chat as it was when asked; its answer waits for a command and a /reload there",
  tty,
  async (t) => {
    const { pi, rex, ui } = await askAside(t);
    assert.match(ui.screen, /The end\./);
    const [program] = Object.values(rex().state.programs);
    assert.equal(rex().state.focused, rex().panes[0], "the user asks there at once");
    assert.equal(program.interactive, true, "with the variables of the user's shell");
    assert.deepEqual(Object.keys(program.env).sort(), [
      "PI_CODING_AGENT_DIR",
      "PI_CODING_AGENT_SESSION_DIR",
      "PI_OFFLINE",
    ]);
    // The chat goes on before the other Pi has started.
    ui.send("Another question");
    await ui.see("Understood.");
    const pane = paneOf(t, pi, rex);
    await pane.see(/^\[Reply #1\]$/m);
    ui.send("/reload");
    await ui.see(/Reloaded/);
    pane.send("Over what?");
    await pane.see(/Nothing else\.[^]*↓40/, "the answer is complete");
    const prompts = pi.model.requests.at(-1).messages.filter(({ role }) => role === "user");
    assert.deepEqual(
      prompts.map((message) => textOf(message).split("\n")[0]),
      ["Explain", "[Reply #1] Over what?"],
    );
    ui.type("!pwd");
    await ui.see("!pwd");
    press(pane, "aside");
    await ui.see("The prompt holds a command.");
    await pane.see("The answer waits");
    assert.equal(letters(pi).length, 1);
    ui.key("C-u");
    await ui.see("[Reply #1] the side conversation's answer · “Over the **policy**.");
    assert.deepEqual(letters(pi), []);
    await until(() => rex().state.focused === FakeRex.PI, "the comment is typed at the prompt it is for");
    ui.send("Go on with that.");
    await ui.see((view) => view.split("Understood.").length === 3, "the model has the answer");
    assert.match(
      said(pi.model.requests.at(-1)),
      /^\[Reply #1\] Go on with that\.\n\n[^]*> Over the \*\*policy\*\*\.\n>\n> Nothing else\.$/,
    );
    await ui.exit();
  },
);

test(
  "an answer comes to the chat it was asked from and to no other, also when that is opened later",
  tty,
  async (t) => {
    const { pi, rex, ui } = await askAside(t);
    const pane = paneOf(t, pi, rex);
    await pane.see(/^\[Reply #1\]$/m);
    pane.send("Over what?");
    await pane.see(/Nothing else\.[^]*↓40/, "the answer is complete");
    ui.send("/new");
    await ui.see((view) => !view.includes("The end.") && !view.includes("/new"), "a blank chat");
    ui.send("Another chat");
    await ui.see("Understood.");
    press(pane, "aside");
    await pane.see("The answer waits");
    assert.doesNotMatch(ui.screen, /Reply #|policy/);
    await ui.exit();
    const again = pi.terminal(t, { columns: 100, rows: 40, session: "main" });
    await again.see("[Reply #1] the side conversation's answer · “Over the **policy**.");
    assert.match(again.screen, /The end\./);
  },
);
