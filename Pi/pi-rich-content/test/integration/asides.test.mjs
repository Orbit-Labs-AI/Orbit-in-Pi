import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { readJson, readLines, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { ASIDE_NOTE } from "../../src/messages/chips.ts";
import { Asides } from "../../src/replies/asides.ts";
import { Mailbox } from "../../src/replies/mailbox.ts";
import { sdk } from "../support/host.mjs";
import { sessionScope } from "../support/scope.mjs";

const QUOTE = { text: "It is **positive**.", source: { kind: "answer", title: "your answer" } };
const REPLY = { passages: [QUOTE], comment: "What is the sample?" };
const user = (text) => ({ role: "user", content: [{ type: "text", text }], timestamp: 1 });
const assistant = (text) => ({
  role: "assistant",
  content: [{ type: "text", text }],
  stopReason: "stop",
  timestamp: 2,
});
const saidIn = (entries) => entries.flatMap(({ message }) => (message ? [message.content[0].text] : []));

/** The side conversations of a session, without Rex, and a `pi` that only writes down how it was started. */
function chat(t, dir, session) {
  const [notes, prompt, widgets] = [[], [], []];
  let [ended, repainted] = [0, 0];
  const scope = sessionScope(dir, {
    screen: { stop() {}, start() {}, requestRender() {} },
    ui: { notify: (message) => notes.push(message), setWidget: (_name, lines) => widgets.push(lines) },
    context: { sessionManager: session, shutdown: () => (ended += 1) },
  });
  const reply = (quote) => prompt.push(quote) > 0;
  const mailbox = new Mailbox(scope, { reply, arrived() {} });
  const asides = new Asides(scope, { reply, repaint: () => (repainted += 1) }, mailbox);
  t.after(() => (scope.end(), mailbox.dispose()));
  return { asides, scope, ended: () => ended, mailbox, notes, prompt, repainted: () => repainted, widgets };
}

function fixture(t) {
  const dir = writeFiles(tempDir(t), {
    "pi.mjs": `import { writeFileSync } from "node:fs"; writeFileSync("started", JSON.stringify(process.argv.slice(2)));`,
  });
  const { argv } = process;
  process.argv = [argv[0], join(dir, "pi.mjs"), "--no-builtin-tools", "--model", "x"];
  t.after(() => (process.argv = argv));
  const session = sdk.SessionManager.create(dir, join(dir, "sessions"));
  const started = () => readJson(join(dir, "started"));
  return { ...chat(t, dir, session), dir, session, started };
}

test("a side conversation knows this branch of the chat up to the question, and nothing that is said later", async (t) => {
  const { asides, dir, repainted, session, started } = fixture(t);
  session.appendMessage(user("One"));
  const first = session.appendMessage(assistant("First"));
  session.appendMessage(user("Left again"));
  session.appendMessage(assistant("Never mind"));
  session.branch(first);
  for (const said of [
    ["One", "First"],
    ["One", "First", "Two", "Second"],
  ]) {
    await asides.open(REPLY);
    session.appendMessage(user("Two"));
    session.appendMessage(assistant("Second"));
    const [flag, file, ...flags] = started();
    assert.deepEqual([flag, ...flags], ["--session", "--no-builtin-tools"], "the tools and instructions of this chat");
    const [header, ...entries] = readLines(file);
    assert.deepEqual(saidIn(entries), said);
    assert.equal(header.parentSession, session.getSessionFile());
    assert.equal(entries.find(({ type }) => type === "session_info").name, "Aside: It is **positive**.");
  }
  assert.equal(saidIn(session.getBranch()).length, 6, "the chat itself has no trace of them");
  assert.equal(repainted(), 2, "the terminal has forgotten the pictures of the chat");
  assert.equal(dir, session.getCwd());
});

test("a chat that has not begun or is not saved says why there is no side conversation", async (t) => {
  const { asides, notes, session } = fixture(t);
  await asides.open(REPLY);
  const unsaved = chat(t, tempDir(t), sdk.SessionManager.inMemory("/work"));
  await unsaved.asides.open(REPLY);
  assert.equal(session.getEntries().length, 0);
  for (const [note] of [notes, unsaved.notes])
    assert.match(note, /is a copy of the chat, and this one has not begun, or is not saved/);
});

test("a side conversation begins with its passage, and still is one after a reload or when it is opened again", async (t) => {
  const { asides, dir, session, started } = fixture(t);
  session.appendMessage(user("One"));
  session.appendMessage(assistant("First"));
  assert.equal(asides.isAside, false);
  assert.equal(asides.note, undefined);
  await asides.open(REPLY);
  const own = sdk.SessionManager.open(started()[1]);
  const aside = chat(t, dir, own);
  assert.equal(aside.asides.isAside, true);
  aside.asides.begin(false);
  assert.deepEqual(aside.prompt, [REPLY]);
  assert.match(aside.widgets[0][0], /^Side conversation · /);
  aside.asides.begin(true);
  assert.equal(aside.prompt.length, 1, "a reload leaves the prompt as it is");
  assert.equal(aside.asides.note, ASIDE_NOTE);
  await aside.asides.handBack(undefined);
  assert.match(aside.notes[0], /no answer to send back yet/, "what came along from the chat is none");
  own.appendMessage(user("Why?"));
  own.appendMessage(assistant("Because."));
  assert.equal(aside.asides.note, undefined, "the model is told once");
  const later = chat(t, dir, sdk.SessionManager.open(started()[1]));
  later.asides.begin(false);
  assert.deepEqual([later.asides.isAside, later.prompt], [true, []]);
});

test("a side conversation ends once its answer has arrived, and stays with it while the chat is elsewhere", async (t) => {
  const { asides, dir, mailbox, prompt, session, started } = fixture(t);
  session.appendMessage(user("One"));
  session.appendMessage(assistant("First"));
  await asides.open(REPLY);
  const own = sdk.SessionManager.open(started()[1]);
  own.appendMessage(user("Why?"));
  own.appendMessage(assistant("Because."));
  const aside = chat(t, dir, own);
  mailbox.dispose();
  await aside.asides.handBack(undefined);
  assert.equal(aside.ended(), 0);
  assert.match(aside.notes[0], /The answer waits, and will be at its prompt then/);
  mailbox.listen();
  await Promise.all([
    aside.asides.handBack([{ ...QUOTE, text: "Only this." }, QUOTE]),
    aside.asides.handBack([{ ...QUOTE, text: "Only this." }]),
  ]);
  assert.equal(aside.ended(), 1);
  assert.deepEqual(
    prompt.at(-1).passages.map(({ text }) => text),
    ["Only this.", QUOTE.text],
  );
  assert.equal(prompt.at(-1).passages[0].source.title, "what you answered in a side conversation");
});

test("a busy or aborted turn never hands back the answer to the preceding question", async (t) => {
  const { asides, session, dir, started, prompt } = fixture(t);
  session.appendMessage(user("Start"));
  session.appendMessage(assistant("Ready."));
  await asides.open(REPLY);
  const own = sdk.SessionManager.open(started()[1]);
  own.appendMessage(user("One"));
  own.appendMessage(assistant("First."));
  own.appendMessage(user("Two"));
  const child = chat(t, dir, own);
  child.scope.ctx.isIdle = () => false;
  await child.asides.handBack([QUOTE]);
  assert.deepEqual(prompt, []);
  assert.match(child.notes.at(-1), /wait for this answer/i);
  child.scope.ctx.isIdle = () => true;
  await child.asides.handBack(undefined);
  assert.deepEqual(prompt, []);
  assert.match(child.notes.at(-1), /no answer/i);
});

test("what came along from the chat goes back by its own name, and only the rest as said aside", async (t) => {
  const { asides, dir, mailbox, prompt, session, started } = fixture(t);
  session.appendMessage(user("Start"));
  session.appendMessage(assistant("Ready."));
  mailbox.listen(true);
  await asides.open(REPLY);
  const child = chat(t, dir, sdk.SessionManager.open(started()[1]));
  const passage = (said, title) => ({
    text: "Ready.",
    source: { kind: "answer", title, anchor: JSON.stringify([[said, 0, 0, 0], [said, 0, 0, 6], "x"]) },
  });
  const [before, after] = [2, Date.now() + 60_000];
  for (const [said, title, named] of [
    [before, "your answer to “Start”", "your answer to “Start”"],
    [after, "your answer", "what you answered in a side conversation"],
    [after, "your answer to “Why?”", "what you answered in a side conversation to “Why?”"],
    [after, "my message", "my message in a side conversation"],
  ]) {
    await child.asides.handBack([passage(said, title)]);
    assert.deepEqual(prompt.pop().passages[0], {
      ...passage(said, title),
      source: { ...passage(said, title).source, title: named },
    });
  }
});
