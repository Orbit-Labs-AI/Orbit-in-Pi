import assert from "node:assert/strict";
import { test } from "node:test";
import { textOf } from "../../../../scripts/pi/testkit/model.mjs";
import { TERMINAL_PLATFORM } from "../../../../scripts/pi/testkit/terminal.mjs";
import { Mailbox } from "../../src/replies/mailbox.ts";
import { richPi } from "../support/pi.mjs";

const editor = `#!/usr/bin/env node
const fs = require("node:fs");
setTimeout(()=>process.exit(1),10000);
process.stdin.once("data",()=>{
  fs.appendFileSync(process.argv[2],", edited");
  process.exit(0);
});
console.log("Editing the draft");
`;

test(
  "a reply arriving in Ctrl+G follows the draft into a new chat, with its quotation and comment",
  { skip: !TERMINAL_PLATFORM, timeout: 30000 },
  async (t) => {
    const pi = await richPi(t, {
      files: { "pi-rich-content/letters/.keep": "", "keybindings.json": { "app.session.new": "ctrl+shift+n" } },
      programs: { editdraft: editor },
      respond: (_, turn) => (turn === 1 ? "First answer." : "Got it."),
    });
    pi.env.EDITOR = pi.env.VISUAL = "editdraft";
    const ui = pi.terminal(t, { session: "draft", columns: 40, rows: 32 });
    await ui.see("Fixture ready");
    ui.send("Explain");
    await ui.see("First answer.");
    ui.type("My draft");
    await ui.see("My draft");
    ui.type("\x07");
    await ui.see("Editing the draft");
    const sender = new Mailbox(
      { live: true, agentDir: pi.agentDir, ctx: { sessionManager: { getSessionId: () => "page" } } },
      {},
    );
    const { id } = pi.session("draft").find((entry) => entry.type === "session");
    const letter = sender.send(id, {
      passages: [{ text: "First answer.", source: { kind: "answer", title: "your answer" } }],
      comment: "Check this.",
    });
    assert.equal(await sender.arrived(letter), true, "Pi accepted the reply while the editor was open");
    ui.key("Enter");
    await ui.see("My draft, edited [Reply #1]");
    await ui.see("[Reply #1] Check this.");
    ui.type("\x1b[110;6u");
    await ui.see(
      (view) => view.includes("another chat") && view.includes("My draft, edited [Reply #1]"),
      "draft in the new session",
    );
    ui.key("Enter");
    await ui.see("Got it.");
    const message = pi.model.requests.at(-1).messages.findLast(({ role }) => role === "user");
    assert.equal(
      textOf(message),
      "My draft, edited [Reply #1]\n\n[Reply #1] to an answer in another chat:\n\n> First answer.\n\nCheck this.",
    );
    await ui.exit();
  },
);
