import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import { test } from "node:test";
import { stripVTControlCharacters as strip } from "node:util";
import { tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { sentPrompts } from "../../src/attachments/sent.ts";
import { onPromptExpand, onPromptExpanded, unfold } from "../../src/kit/prompt.ts";
import { ASIDE_NOTE } from "../../src/messages/chips.ts";
import { replyFrom } from "../../src/replies/reply.ts";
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
    add: (quote) => attachments.waiting.add(replyFrom(quote)),
    ctx,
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

for (const width of [32, 40])
  test(`the active comment wraps at ${width} columns and every row opens it, even with file previews off`, async (t) => {
    const { add, attachments, editor, key } = prompt(t, { settings: { "attachments.preview": false } });
    const before = tui.getCapabilities();
    tui.setCapabilities({ ...before, hyperlinks: true });
    t.after(() => tui.setCapabilities(before));
    const { waiting, widget } = attachments;
    const clicks = [];
    const updates = [];
    waiting.onOpen((entry) => clicks.push(entry.id));
    waiting.onChange((entries) => updates.push(entries.map((item) => item.comment)));
    add(answer("A.", "Check this."));
    const text = "Compare costs and taxes.\n先核对表格，再比较两项总额。";
    add({ ...page, comment: text });
    const rows = widget.render(width);
    await Promise.resolve();
    assert.deepEqual(updates, [["Check this.", text]]);
    for (const row of rows) assert.ok(tui.visibleWidth(row) <= width, strip(row));
    const shown = rows.map(strip).join("").replaceAll(/\s/g, "");
    assert.ok(shown.includes(text.replaceAll(/\s/g, "")), shown);
    for (let y = 0; y < rows.length; y++) widget.handleMouse({ type: "click", button: "left", x: 3, y });
    assert.deepEqual(clicks, [1, ...rows.slice(1).map(() => 2)]);
    const draft = editor.render(width);
    const chip = draft.find((row) => row.includes("[Reply #1]"));
    assert.ok(attachments.openLink(tui.getOsc8LinkAtColumn(chip, strip(chip).indexOf("[Reply")), false));
    assert.equal(clicks.at(-1), 1);
    key("\x01");
    assert.equal(waiting.atCursor().id, 1);
    assert.ok(widget.render(width).map(strip).join("\n").includes("the answer"));
    waiting.change(1, "New");
    widget.render(width);
    await Promise.resolve();
    assert.deepEqual(updates.at(-1), ["New", text]);
  });

test("the editor stays available during translation without recycling the pending reply number", async (t) => {
  const { add, attachments, editor, ctx, session } = prompt(t);
  const handlers = [];
  const host = { events: new EventEmitter(), on: (_, handler) => handlers.push(handler) };
  const translating = Promise.withResolvers();
  const release = Promise.withResolvers();
  onPromptExpand(host, (event, context, run) => attachments.input(event, context, run));
  onPromptExpanded(host, async (event) => {
    translating.resolve();
    await release.promise;
    return { action: "transform", text: event.text.replace("为什么？", "Why?") };
  });
  add(answer("First.", "为什么？"));
  const text = editor.getText().trim();
  editor.addToHistory(text);
  editor.setText("");
  const delivery = handlers[0]({ source: "interactive", text }, ctx);
  await translating.promise;
  add(answer("Second.", "Why?"));
  release.resolve();
  const first = await delivery;
  attachments.messageStart({ role: "user", content: first.text });
  assert.equal(editor.getText(), "[Reply #2] ");
  assert.equal(session.getEntries().at(-1)?.customType, "orbit.rich-content.replies");
  assert.equal(attachments.waiting.list()[0].passages[0].text, "Second.");
});

test("the SDK expands a skill before the quotation and recall restores its invocation", async (t) => {
  const { add, attachments, editor, dir, session, ctx, key, drawn } = prompt(t);
  writeFiles(dir, { "review/SKILL.md": "---\nname: review\n---\nCheck the examples." });
  const skill = { name: "review", filePath: join(dir, "review/SKILL.md"), baseDir: join(dir, "review") };
  const host = {
    resourceLoader: { getSkills: () => ({ skills: [skill] }) },
    _extensionRunner: {
      emitError(error) {
        throw error;
      },
    },
  };
  editor.setText("/skill:review ");
  add(answer("Very fast.", "Why?"));
  const promptText = editor.getText().trim();
  editor.addToHistory(promptText);
  editor.setText("");
  const sent = await attachments.input({ source: "interactive", text: promptText }, ctx);
  const content = sdk.AgentSession.prototype._expandSkillCommand.call(host, sent.text);
  assert.match(content, /^<skill name="review"/);
  const message = { role: "user", content, timestamp: 0 };
  attachments.messageStart(message);
  const excerpt = sdk.parseSkillBlock(content).userMessage;
  const live = drawn(excerpt).lines.join("\n");
  assert.match(live, /1 reply/);
  assert.doesNotMatch(live, /skill name|Check the examples/);
  session.appendMessage(message);
  sentPrompts().clear();
  editor.addToHistory(content);
  key(UP);
  assert.equal(editor.getText(), promptText);
  assert.equal(attachments.waiting.list()[0].comment, "Why?");
});

test("arrow history distinguishes two otherwise identical prompts with different quotations", async (t) => {
  const { add, attachments, send, key } = prompt(t);
  for (const text of ["One.", "Two."]) {
    add(answer(text, "Why?"));
    await send();
  }
  for (const text of ["Two.", "One."]) {
    key(UP);
    assert.equal(attachments.waiting.list()[0].passages[0].text, text);
  }
});

test("handing over a session reads its translation cards in one pass", (t) => {
  const { attachments, session } = prompt(t);
  for (let i = 0; i < 80; i++) {
    const userMessageId = session.appendMessage({
      role: "user",
      content: "See [Image #" + (i + 1) + "]",
      timestamp: i,
    });
    session.appendCustomEntry("prompt-translation", { userMessageId, original: "看 [Image #" + (i + 1) + "]" });
  }
  const reads = t.mock.method(session, "getEntries");
  attachments.sessionEnds();
  assert.equal(reads.mock.callCount(), 1);
});

test("a reply that changes number on recall stays the passage another comment mentions", async (t) => {
  const { add, attachments, send, key } = prompt(t);
  add(answer("North.", "Check this."));
  add(answer("West.", "Compare with [Reply #1]."));
  await send();
  add(answer("New draft.", "What?"));
  key("\x01", UP);
  const [first, second] = attachments.waiting.list();
  assert.notEqual(first.id, 1);
  assert.equal(second.comment, `Compare with [Reply #${first.id}].`);
});

test("a malformed translation card leaves the delivered comment available and warns", async (t) => {
  const { add, attachments, send, session, editor, notes } = prompt(t);
  add(answer("North.", "Delivered."));
  const sent = await send();
  const userMessageId = session.getLeafId();
  session.appendCustomEntry("prompt-translation", { userMessageId, original: "Broken" });
  sentPrompts().clear();
  attachments.goingBack(userMessageId);
  editor.setText(sent);
  assert.equal(attachments.waiting.list()[0].comment, "Delivered.");
  assert.match(notes.join("\n"), /translation/i);
});

test("the optional language instruction stays separate from the comment, live and after resume", async (t) => {
  const { add, attachments, drawn, session, editor, ctx, dir } = prompt(t);
  const instruction = "Answer in Chinese.";
  add(answer("Fact.", "为什么？"));
  const run = {};
  const sent = await attachments.input({ text: editor.getText().trim(), source: "interactive" }, ctx, run);
  const translated = "[Reply #1] Why?";
  const content = unfold(sent.text).restore(translated, instruction);
  run.finished({ action: "transform", text: content, languageInstruction: instruction });
  const message = { role: "user", content, timestamp: 1 };
  attachments.messageStart(message);
  const userMessageId = session.appendMessage(message);
  const check = () => {
    const text = drawn(content, userMessageId).lines.join("\n");
    assert.match(text, /Why\?/);
    assert.doesNotMatch(text, /Answer in Chinese/);
  };
  check();
  session.appendCustomEntry("prompt-translation", {
    userMessageId,
    original: "[Reply #1] 为什么？",
    languageInstruction: true,
    translated,
    submitted: translated + "\n\n" + instruction,
  });
  await attachments.dispose();
  sentPrompts().clear();
  const again = attach(dir, editor, { context: { sessionManager: session } });
  t.after(() => again.attachments.dispose());
  check();
});

test("the start of a second chip selects that chip rather than the blank after the first", (t) => {
  const { add, attachments, key } = prompt(t);
  add(answer("First.", "One."));
  add(answer("Second.", "Two."));
  key("\x01", "\x1b[C", "\x1b[C");
  assert.equal(attachments.waiting.atCursor()?.id, 2);
});

test("more than one pending prompt keeps its own reply while the first one translates", async (t) => {
  const { add, attachments, editor, ctx } = prompt(t);
  const submit = () => {
    const text = editor.getText().trim();
    editor.addToHistory(text);
    editor.setText("");
    return { source: "interactive", text };
  };
  add(answer("First.", "One."));
  const run = {};
  const first = await attachments.input(submit(), ctx, run);
  add(answer("Second.", "Two."));
  const second = submit();
  add(answer("Third.", "Three."));
  const third = submit();
  run.finished();
  attachments.messageStart({ role: "user", content: first.text });
  const sent = await attachments.input(second, ctx);
  assert.match(sent?.text ?? "", /> Second\./);
  assert.match((await attachments.input(third, ctx)).text, /> Third\./);
});

test("a rejected image does not stay reserved after an unrelated prompt is submitted", async (t) => {
  const { dir, attachments, editor, ctx, key } = prompt(t);
  const file = join(dir, "photo.png");
  writeFiles(dir, { "photo.png": Buffer.from("89504e470d0a1a0a", "hex") });
  key("\x1b[200~" + file + "\x1b[201~");
  const text = editor.getText();
  editor.addToHistory(text);
  editor.setText("");
  await attachments.input({ source: "interactive", text }, ctx);
  assert.equal(attachments.stats().images, 1);
  editor.addToHistory("Unrelated");
  assert.equal(attachments.stats().images, 0);
});

test("a refused prompt leaves the next draft free to use the same reply number", async (t) => {
  const { add, attachments, editor } = prompt(t);
  add(answer("Never sent."));
  const text = editor.getText();
  editor.addToHistory(text);
  editor.setText("");
  await attachments.input({ type: "input", text, source: "interactive" }, { model: undefined });
  // Pi validates the model only after the input handlers; no message_start follows a refusal.
  add(answer("New reply."));
  assert.match(editor.getText(), /^\[Reply #1\]/);
});

test("each chip goes at the cursor; no part of a comment appears in the draft", async (t) => {
  const { add, editor, send, type, key } = prompt(t);
  type("Please fix: now");
  key("\x01");
  add(answer("It is **positive**.", "First line.\nSecond line."));
  add(page);
  assert.equal(editor.getText(), "[Reply #1] [Reply #2] Please fix: now");
  assert.equal(
    await send(),
    `[Reply #1] [Reply #2] Please fix: now\n\n${ONE}\n\nFirst line.\nSecond line.\n\n${TWO}\n\nMake this a chart.`,
  );
  add(answer("Next."));
  assert.equal(editor.getText(), "[Reply #1] ", "the numbers begin again");
});

test("a chip goes with one Backspace and comes back, passage and all, with undo", async (t) => {
  const { add, editor, key, send } = prompt(t);
  add(answer("It is **positive**.", "why?"));
  key(BACKSPACE, BACKSPACE);
  assert.equal(editor.getText(), "");
  key(UNDO, UNDO);
  assert.equal(editor.getText(), "[Reply #1] ");
  add(page);
  key(UNDO);
  assert.equal(editor.getText(), "[Reply #1] ", "one step takes back a reply with its comment");
  assert.equal(await send(), `${ONE}\n\nwhy?`);
});

test("↑ brings a prompt back with its replies, in this Pi and in one that resumes the session", async (t) => {
  const session = sdk.SessionManager.inMemory("/work");
  const { add, dir, editor, key, notes, send } = prompt(t, { session });
  add(answer("It is **positive**.", "why?"));
  key("\n");
  key(`\x1b[200~${join(dir, "report.pdf")}\x1b[201~`);
  const first = await send();
  assert.match(
    first,
    /^\[Reply #1\] \n\[PDF #2\]\n\n\[Reply #1\] to your answer:\n\n> It is \*\*positive\*\*\.\n\nwhy\?\n\n\[PDF #2: /,
  );
  key(UP);
  assert.equal(editor.getText(), "[Reply #1] \n[PDF #3]");
  assert.equal(await send(), first.replaceAll("PDF #2", "PDF #3"));
  // Another process: it knows the prompt only as the session holds it, and Pi fills the history from there.
  sentPrompts().clear();
  editor.setText("");
  editor.addToHistory(first);
  key(UP);
  assert.equal(editor.getText(), "[Reply #1] \n[PDF #4]");
  assert.equal(await send(), first.replaceAll("PDF #2", "PDF #4"));
  assert.deepEqual(notes, []);
});

test("a resumed prompt keeps every reply with its passage, also one that another reply names", async (t) => {
  const { add, editor, key, send } = prompt(t);
  add(answer("North returned 14%.", "Check this."));
  add(answer("West returned 41%.", "Compare this with [Reply #1]."));
  const draft = editor.getText().trim();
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
  const { add, attachments, drawn, send, shown } = prompt(t, { session });
  const before = tui.getCapabilities();
  tui.setCapabilities({ ...before, hyperlinks: true });
  t.after(() => tui.setCapabilities(before));
  const cells = {
    ...page,
    source: { ...page.source, path: "/work/a.xlsx", place: "Orders!B2:C3", anchor: '{"sheet":0,"top":2}' },
  };
  const { comment: _comment, ...quote } = cells;
  add(cells);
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
  const { add, editor, send } = prompt(t);
  const text = replyFrom({ text: "The peak demand was 20 % higher on Fridays.\n".repeat(25_000), source: page.source });
  add(text);
  const sent = await send();
  assert.ok(sent.length < 6200, String(sent.length));
  assert.match(sent, /\n> \[… the middle is left out …\]\n/);
  assert.ok(sentPrompts().find(sent).items[0].passages[0].text.length < 6000);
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
  const { add, attachments, editor, send } = prompt(t, { idle: () => false });
  add(answer("It is **positive**.", "why?"));
  const text = editor.getText();
  editor.render(80);
  editor.setText("");
  const context = { model: { input: ["text"] }, ui: { notify() {} } };
  const first = await attachments.input({ type: "input", text: text.trim(), source: "interactive" }, context);
  add(page);
  const second = await attachments.input(
    { type: "input", text: editor.getText().trim(), source: "interactive" },
    context,
  );
  editor.setText(`${first.text}\n\n${second.text}`);
  assert.equal(editor.getText(), "[Reply #1]\n\n[Reply #2]");
  assert.equal(await send(), `${ONE}\n\nwhy?\n\n${TWO}\n\nMake this a chart.`);
});

test("a sent message shows the chips and a line for each passage", async (t) => {
  const { add, drawn, send } = prompt(t);
  add(answer("It is **positive**.", "why?"));
  add(page);
  const sent = await send();
  assert.deepEqual(
    drawn(sent).lines.map((line) => line.trim()),
    [
      "[Reply #1] [Reply #2]",
      "[Reply #1] why?",
      "the answer · “It is **positive**.”",
      "[Reply #2] Make this a chart.",
      "Revenue, under “Q3” · “EMEA grew by 14 %.”",
      "2 replies",
    ],
  );
  const [entry] = sentPrompts().find(sent).items;
  assert.equal(entry.kind, "reply");
});

test("a long comment and its source stay behind their label in a narrow chat", async (t) => {
  const { add, drawn, send } = prompt(t);
  add(answer("It is **positive**, and stays so.", "Why does it stay so?\nAnd for how long does it?"));
  const rows = drawn(await send(), undefined, 34).lines;
  const from = rows.findIndex((row) => row.includes("[Reply #1] Why"));
  assert.deepEqual(
    rows
      .slice(
        from,
        rows.findIndex((row) => row.includes("1 reply")),
      )
      .map((row) => row.trimEnd()),
    [
      " [Reply #1] Why does it stay so?",
      "            And for how long does",
      "            it?",
      "   the answer · “It is",
      "   **positive**, and stays so.”",
    ],
  );
});

test("lines that Pi adds about pictures leave a message with its replies", async (t) => {
  const { add, drawn, send, session } = prompt(t);
  add(page);
  const sent = await send("\n[Image: original 3000x2000, displayed at 1500x1000.]");
  assert.match(drawn(sent, session.getLeafId()).lines.join("\n"), /1 reply/);
});

test("a message shows what came with it in one line for each, however narrow, or all of it when it was changed", async (t) => {
  const { add, drawn, send, session } = prompt(t);
  add(page);
  const sent = await send();
  const id = session.getLeafId();
  assert.equal(drawn(sent, id, 30).lines.filter((row) => row.includes("Revenue")).length, 1);
  const changed = drawn(`Please: ${sent}`, id).lines.join("\n");
  assert.match(changed, /EMEA grew by 14 %/, "nothing hides behind a label");
  assert.doesNotMatch(changed, /1 reply/);
});

test("an image note appended by Pi is never part of the comment on recall", async (t) => {
  const { add, attachments, send, key, editor } = prompt(t);
  add(page);
  const sent = await send("\n[Image: original 3000x2000, displayed at 1500x1000.]");
  sentPrompts().clear();
  editor.addToHistory(sent);
  key(UP);
  assert.equal(attachments.waiting.list()[0].comment, page.comment);
});

test("an example of an image note written in the comment itself remains editable", async (t) => {
  const { add, attachments, send, key, editor } = prompt(t);
  const comment = "Keep the example.\n[Image: original 3000x2000, displayed at 1500x1000.]";
  add({ ...page, comment });
  const sent = await send();
  sentPrompts().clear();
  editor.addToHistory(sent);
  key(UP);
  assert.equal(attachments.waiting.list()[0].comment, comment);
});

test("a prompt that is a command takes no reply, and says when it can take one again", async (t) => {
  let free = 0;
  const { add, attachments, editor, type } = prompt(t, { free: () => (free += 1) });
  const draw = async () => (attachments.widget.render(80), Promise.resolve());
  await draw();
  type("!ls");
  await draw();
  assert.equal(add(answer("x")), false);
  assert.equal(editor.getText(), "!ls");
  assert.equal(free, 0);
  editor.setText("");
  await draw();
  await draw();
  assert.equal(free, 1);
  assert.equal(add(answer("x")), true);
});

test("replies work with attachments switched off", async (t) => {
  const { add, editor, key, send } = prompt(t, { settings: { "attachments.enabled": false } });
  add(answer("It is **positive**.", "why?"));
  const sent = await send();
  assert.equal(sent, `${ONE}\n\nwhy?`);
  key(UP);
  assert.equal(editor.getText(), "[Reply #1]");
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

test("removing the current reply removes all its chips, and Undo brings the edited comment back", async (t) => {
  const { add, attachments, editor, key, send } = prompt(t);
  add(page);
  const { waiting } = attachments;
  assert.equal(waiting.atCursor().id, 1);
  waiting.change(1, "New comment.");
  key("\x1b[200~[Reply #1]\x1b[201~");
  waiting.remove(1);
  assert.equal(editor.getText(), "");
  key(UNDO);
  assert.equal(waiting.list()[0].comment, "New comment.");
  assert.equal((await send()).match(/New comment\./g).length, 1);
});

test("a reply that arrived during an external edit survives, but a deliberate deletion sticks", (t) => {
  const { add, editor, type } = prompt(t);
  type("My draft");
  add(page);
  editor.setText("My draft, edited");
  assert.equal(editor.getText(), "My draft, edited [Reply #1] ");
  editor.render(40);
  editor.setText("My draft, edited");
  assert.equal(editor.getText(), "My draft, edited");
});

test("the same prompt remains editable across reload and a session change, with the right source", async (t) => {
  const { add, editor, attachments, session, dir } = prompt(t);
  add(answer("High.", "Check this."));
  attachments.sessionEnds(true);
  await attachments.dispose();
  const restored = attach(dir, editor, { context: { sessionManager: session } });
  assert.equal(restored.attachments.waiting.list()[0].comment, "Check this.");
  restored.attachments.sessionEnds(false);
  await restored.attachments.dispose();
  const next = attach(dir, editor, { context: { sessionManager: sdk.SessionManager.inMemory(dir) } });
  t.after(() => next.attachments.dispose());
  const caption = next.attachments.widget.render(40).map(strip).join("\n");
  assert.match(caption, /an answer in another chat/);
  const sent = await next.attachments.input({ text: editor.getText(), source: "interactive" }, next.ctx);
  assert.match(sent.text, /to an answer in another chat:\n\n> High\.\n\nCheck this\./);
});

test("a newer question changes which answer the model is told about", async (t) => {
  const { session, add, send } = prompt(t);
  const old = answer("Over 14%.", "Source?");
  old.source.anchor = JSON.stringify([[12, 0, 0, 0], [12, 0, 0, 9], "q"]);
  add(old);
  session.appendMessage({ role: "user", content: "Next question.", timestamp: 13 });
  session.appendMessage({ role: "assistant", content: [], timestamp: 14 });
  assert.match(await send(), /to an earlier answer of yours:/);
  assert.equal(session.getEntries().at(-2).customType, "orbit.rich-content.replies");
});

for (const order of ["translate first", "expand first"])
  test(
    "translated prompts keep the original comment through queue, transcript, tree and history: " + order,
    async (t) => {
      const { add, attachments, editor, ctx, key, session, drawn } = prompt(t, { idle: () => false });
      const { waiting } = attachments;
      const handlers = [];
      const host = { events: new EventEmitter(), on: (_, handler) => handlers.push(handler) };
      const expand = () => onPromptExpand(host, (event, context, run) => attachments.input(event, context, run));
      let cancel = false;
      const translate = () =>
        onPromptExpanded(host, ({ text }) => {
          const { typed, restore } = unfold(text);
          assert.equal(typed, "[Reply #1] 为什么？");
          if (cancel) {
            editor.setText(typed);
            return { action: "handled" };
          }
          return { action: "transform", text: restore(typed.replace("为什么？", "Why?")) };
        });
      if (order === "translate first") {
        translate();
        expand();
      } else {
        expand();
        translate();
      }
      const submit = async () => {
        const text = editor.getText().trim();
        editor.addToHistory(text);
        editor.setText("");
        let event = { text, source: "interactive" };
        for (const handler of handlers) {
          const result = await handler(event, ctx);
          if (result?.action === "transform") event = { ...event, text: result.text };
          if (result?.action === "handled") return;
        }
        return event.text;
      };
      add(answer("原文", "为什么？"));
      cancel = true;
      assert.equal(await submit(), undefined);
      assert.equal(editor.getText(), "[Reply #1]");
      cancel = false;
      editor.setText(await submit());
      assert.equal(editor.getText(), "[Reply #1]");
      assert.equal(waiting.list()[0].comment, "为什么？");
      const text = await submit();
      assert.equal(text, "[Reply #1] to your answer:\n\n> 原文\n\nWhy?");
      const message = { role: "user", content: text, timestamp: 0 };
      attachments.messageStart(message);
      const userMessageId = session.appendMessage(message);
      session.appendCustomEntry("prompt-translation", {
        userMessageId,
        original: "[Reply #1] 为什么？",
        status: "translated",
        translated: "[Reply #1] Why?",
        submitted: text,
      });
      const transcript = drawn(text, userMessageId).lines.join("\n");
      assert.match(transcript, /1 reply/);
      assert.match(transcript, /Why\?/);
      assert.doesNotMatch(transcript, /to your answer:/);
      sentPrompts().clear();
      attachments.goingBack(userMessageId);
      editor.setText(text);
      assert.equal(editor.getText(), "[Reply #1]");
      assert.equal(waiting.list()[0].comment, "为什么？");
      await submit();
      sentPrompts().clear();
      editor.addToHistory(text);
      key(UP);
      assert.equal(waiting.list()[0].comment, "为什么？");
    },
  );
