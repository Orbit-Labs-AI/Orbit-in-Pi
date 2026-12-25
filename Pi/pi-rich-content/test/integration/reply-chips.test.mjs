import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { stripVTControlCharacters as strip } from "node:util";
import { tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { sentPrompts } from "../../src/attachments/sent.ts";
import { ASIDE_NOTE } from "../../src/messages/chips.ts";
import { quoteFrom } from "../../src/replies/quote.ts";
import { attach, promptEditor } from "../support/attachments.mjs";
import { sdk, tui } from "../support/host.mjs";

const UP = "\x1b[A";
const UNDO = "\x1f";
const BACKSPACE = "\x7f";
const answer = (text, comment) => ({
  text,
  source: { kind: "answer", title: "your answer" },
  ...(comment ? { comment } : {}),
});
const page = {
  text: "EMEA grew by 14 %.",
  source: { kind: "page", title: "Revenue", path: "/work/revenue.html", place: "under “Q3”" },
  comment: "Make this a chart.",
};
const ONE = "[Reply #1] to your answer:\n\n> It is **positive**.";
const TWO = "[Reply #2] to the page “Revenue”, under “Q3” (/work/revenue.html):\n\n> EMEA grew by 14 %.";

function prompt(t, { session = sdk.SessionManager.inMemory("/work"), settings, note, free, idle = () => true } = {}) {
  sdk.initTheme("dark", false);
  const dir = writeFiles(tempDir(t), { "report.pdf": "%PDF-1.7" });
  const editor = promptEditor();
  const notes = [];
  const shown = [];
  const { attachments, ctx } = attach(dir, editor, {
    context: { sessionManager: session, isIdle: idle },
    ui: {
      theme: sdk.getMarkdownTheme && { fg: (_color, text) => text },
      notify: (message) => notes.push(message),
      pasteToEditor: (text) => editor.handleInput(`\x1b[200~${text}\x1b[201~`),
    },
    settings,
    show: (quote) => shown.push(quote),
    note,
    free,
    api: { appendEntry: (type, data) => session.appendCustomEntry(type, data) },
  });
  t.after(() => {
    attachments.dispose();
    sentPrompts().clear();
  });
  return {
    attachments,
    dir,
    session,
    editor,
    notes,
    shown,
    key: (...keys) => keys.forEach((key) => editor.handleInput(key)),
    type: (text) => [...text].forEach((key) => editor.handleInput(key)),
    /** Enter: the history gets what the editor shows, then the prompt goes through the extension into the session. */
    async send(added = "") {
      const text = editor.getExpandedText().trim();
      editor.addToHistory(text);
      editor.setText("");
      const result = await attachments.input({ type: "input", text, source: "interactive", images: [] }, ctx);
      const sent = (result?.text ?? text) + added;
      const message = { role: "user", content: [{ type: "text", text: sent }], timestamp: 0 };
      attachments.messageStart(message);
      session.appendMessage(message);
      return sent;
    },
    /** A message as Pi draws it, one of the session under its ID. */
    drawn(text, id, columns = 70) {
      const message = new sdk.UserMessageComponent(text, sdk.getMarkdownTheme(), 1, [], id);
      const rows = message.render(columns);
      return { rows, lines: rows.map((row) => strip(row).trimEnd()).filter((row) => row.trim()) };
    },
  };
}

test("each reply gets a line of its own below the cursor's, with its comment or room for one", async (t) => {
  const { attachments, editor, send, type } = prompt(t);
  type("Please fix:");
  attachments.reply(answer("It is **positive**."));
  assert.equal(editor.getText(), "Please fix:\n[Reply #1] ");
  type("why?");
  attachments.reply(page);
  assert.equal(editor.getText(), "Please fix:\n[Reply #1] why?\n[Reply #2] Make this a chart.");
  assert.equal(await send(), `Please fix:\n\n${ONE}\n\nwhy?\n\n${TWO}\n\nMake this a chart.`);
  attachments.reply(answer("Next."));
  assert.equal(editor.getText(), "[Reply #1] ", "the numbers begin again");
});

test("a chip goes with one Backspace and comes back, passage and all, with undo", async (t) => {
  const { attachments, editor, key, send, type } = prompt(t);
  attachments.reply(answer("It is **positive**."));
  key(BACKSPACE, BACKSPACE);
  assert.equal(editor.getText(), "");
  key(UNDO, UNDO);
  assert.equal(editor.getText(), "[Reply #1] ");
  type("why?");
  attachments.reply(page);
  key(UNDO);
  assert.equal(editor.getText(), "[Reply #1] why?", "one step takes back a reply with its comment");
  assert.equal(await send(), `${ONE}\n\nwhy?`);
});

test("↑ brings a prompt back with its replies, in this Pi and in one that resumes the session", async (t) => {
  const session = sdk.SessionManager.inMemory("/work");
  const { attachments, dir, editor, key, notes, send, type } = prompt(t, { session });
  attachments.reply(answer("It is **positive**."));
  type("why?");
  key("\n");
  key(`\x1b[200~${join(dir, "report.pdf")}\x1b[201~`);
  const first = await send();
  assert.match(first, /^\[Reply #1\] to your answer:\n\n> It is \*\*positive\*\*\.\n\nwhy\?\n\[PDF #2\]\n\n\[PDF #2: /);
  key(UP);
  assert.equal(editor.getText(), "[Reply #1] why?\n[PDF #3]");
  assert.equal(await send(), first.replaceAll("PDF #2", "PDF #3"));
  // Another process: it knows the prompt only as the session holds it, and Pi fills the history from there.
  sentPrompts().clear();
  editor.setText("");
  editor.addToHistory(first);
  key(UP);
  assert.equal(editor.getText(), "[Reply #1] why?\n[PDF #4]");
  assert.equal(await send(), first.replaceAll("PDF #2", "PDF #4"));
  assert.deepEqual(notes, []);
});

test("a resumed prompt keeps every reply with its passage, also one that another reply names", async (t) => {
  const { attachments, editor, key, send } = prompt(t);
  attachments.reply(answer("North returned 14%.", "Check this."));
  attachments.reply(answer("West returned 41%.", "Compare this with [Reply #1]."));
  const draft = editor.getText();
  const sent = await send();
  sentPrompts().clear();
  editor.addToHistory(sent);
  key(UP);
  assert.equal(editor.getText(), draft);
  assert.equal(await send(), sent);
});

test("a sample of a reply that the user typed is shown and taken back as they typed it", async (t) => {
  const { drawn, editor, key, send } = prompt(t);
  const text = `Translate this sample:\n\n\`\`\`md\n${ONE}\n\nWhy?\n\`\`\``;
  editor.setText(text);
  assert.equal(await send(), text);
  const { lines } = drawn(text);
  assert.ok(
    lines.some((line) => line.includes("[Reply #1] to your answer:")),
    lines.join("\n"),
  );
  assert.ok(!lines.some((line) => line.includes("1 reply")), lines.join("\n"));
  sentPrompts().clear();
  editor.addToHistory(text);
  key(UP);
  assert.equal(editor.getText(), text);
});

test("a label of a sent message leads to the very place of its passage, also once the session is resumed", async (t) => {
  const session = sdk.SessionManager.inMemory("/work");
  const { attachments, drawn, send, shown } = prompt(t, { session });
  const before = tui.getCapabilities();
  tui.setCapabilities({ ...before, hyperlinks: true });
  t.after(() => tui.setCapabilities(before));
  const cells = {
    ...page,
    source: { ...page.source, path: "/work/a.xlsx", place: "Orders!B2:C3", anchor: '{"sheet":0,"top":2}' },
  };
  const { comment: _comment, ...quote } = cells;
  attachments.reply(cells);
  const sent = await send();
  assert.doesNotMatch(sent, /anchor|"sheet"/);
  const click = ({ rows }) => {
    const row = rows.findLast((line) => line.includes("[Reply #1]"));
    assert.ok(attachments.openLink(tui.getOsc8LinkAtColumn(row, strip(row).indexOf("[Reply")), false));
    return shown.pop();
  };
  assert.deepEqual(click(drawn(sent)), quote, "as it was sent");
  sentPrompts().clear();
  assert.deepEqual(click(drawn(sent, session.getLeafId())), quote, "as the session has it");
});

test("a passage of a million characters weighs no more than its excerpt, in the draft and in the history", async (t) => {
  const { attachments, editor, send } = prompt(t);
  const text = quoteFrom({ text: "The peak demand was 20 % higher on Fridays.\n".repeat(25_000), source: page.source });
  attachments.reply(text);
  const sent = await send();
  assert.ok(sent.length < 6200, String(sent.length));
  assert.match(sent, /\n> \[… the middle is left out …\]\n/);
  assert.ok(sentPrompts().find(sent).items[0].quote.text.length < 6000);
  editor.setText("");
  const limit = 64 * 1024 * 1024;
  const picture = {
    id: 1,
    kind: "image",
    path: "",
    name: "a",
    mimeType: "image/png",
    sizeBytes: 1,
    base64: "x".repeat(limit - 3000),
  };
  sentPrompts().add({ body: "[Image #1]", text: "[Image #1]", items: [picture] });
  assert.ok(sentPrompts().find("[Image #1]"));
  assert.equal(sentPrompts().find(sent), undefined, "replies count in what the history may hold");
});

test("prompts Pi takes out of its queue are chips again, each with its own passage", async (t) => {
  const { attachments, editor, send, type } = prompt(t);
  attachments.reply(answer("It is **positive**."));
  type("why?");
  const text = editor.getText();
  editor.setText("");
  const context = { model: { input: ["text"] }, ui: { notify() {} } };
  const first = await attachments.input({ type: "input", text, source: "interactive" }, context);
  attachments.reply(page);
  const second = await attachments.input({ type: "input", text: editor.getText(), source: "interactive" }, context);
  editor.setText(`${first.text}\n\n${second.text}`);
  assert.equal(editor.getText(), "[Reply #1] why?\n\n[Reply #2] Make this a chart.");
  assert.equal(await send(), `${ONE}\n\nwhy?\n\n${TWO}\n\nMake this a chart.`);
});

test("a sent message shows the chips and a line for each passage", async (t) => {
  const { attachments, drawn, send } = prompt(t);
  attachments.reply(answer("It is **positive**.", "why?"));
  attachments.reply(page);
  const sent = await send();
  assert.deepEqual(
    drawn(sent).lines.map((line) => line.trim()),
    [
      "[Reply #1] why?",
      "[Reply #2] Make this a chart.",
      "[Reply #1] the answer · “It is **positive**.”",
      "[Reply #2] Revenue, under “Q3” · “EMEA grew by 14 %.”",
      "2 replies",
    ],
  );
  const [entry] = sentPrompts().find(sent).items;
  assert.equal(entry.kind, "reply");
});

test("lines that Pi adds about pictures leave a message with its replies", async (t) => {
  const { attachments, drawn, send, session } = prompt(t);
  attachments.reply(page);
  const sent = await send("\n[Image: original 3000x2000, displayed at 1500x1000.]");
  assert.match(drawn(sent, session.getLeafId()).lines.join("\n"), /1 reply/);
});

test("a message shows what came with it in one line for each, however narrow, or all of it when it was changed", async (t) => {
  const { attachments, drawn, send, session } = prompt(t);
  attachments.reply(page);
  const sent = await send();
  const id = session.getLeafId();
  assert.equal(drawn(sent, id, 30).lines.filter((row) => row.includes("[Reply #1] Rev")).length, 1);
  const changed = drawn(`Please: ${sent}`, id).lines.join("\n");
  assert.match(changed, /EMEA grew by 14 %/, "nothing hides behind a label");
  assert.doesNotMatch(changed, /1 reply/);
});

test("a prompt that is a command takes no reply, and says when it can take one again", async (t) => {
  let free = 0;
  const { attachments, editor, type } = prompt(t, { free: () => (free += 1) });
  const draw = async () => (attachments.widget.render(80), Promise.resolve());
  await draw();
  type("!ls");
  await draw();
  assert.equal(attachments.reply(answer("x")), false);
  assert.equal(editor.getText(), "!ls");
  assert.equal(free, 0);
  editor.setText("");
  await draw();
  await draw();
  assert.equal(free, 1);
  assert.equal(attachments.reply(answer("x")), true);
});

test("replies work with attachments switched off", async (t) => {
  const { attachments, editor, key, send, type } = prompt(t, { settings: { "attachments.enabled": false } });
  attachments.reply(answer("It is **positive**."));
  type("why?");
  const sent = await send();
  assert.equal(sent, `${ONE}\n\nwhy?`);
  key(UP);
  assert.equal(editor.getText(), "[Reply #1] why?");
  assert.equal(await send(), sent);
});

test("the first prompt of a side conversation says that it is one, which the chat does not repeat", async (t) => {
  let note = ASIDE_NOTE;
  const { send, type } = prompt(t, { note: () => note });
  type("What is that?");
  const sent = await send();
  assert.equal(sent, `What is that?\n\n${ASIDE_NOTE}`);
  const shown = new sdk.UserMessageComponent(sent, sdk.getMarkdownTheme(), 1, []).render(70).map(strip).join("\n");
  assert.match(shown, /What is that\?/);
  assert.doesNotMatch(shown, /side conversation/);
  note = undefined;
  type("And this?");
  assert.equal(await send(), "And this?");
});
