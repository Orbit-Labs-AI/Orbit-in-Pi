import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { Mailbox } from "../../src/replies/mailbox.ts";
import { sessionScope } from "../support/scope.mjs";

const answer = (text) => ({
  passages: [{ text, source: { kind: "answer", title: "what you answered in a side conversation" } }],
  comment: "",
});

/** A Pi in one of its sessions, with a prompt that takes passages or not. */
function chat(t, dir, session) {
  const [prompt, notes] = [[], []];
  const state = { free: true };
  const scope = sessionScope(dir, {
    ui: { notify: (message) => notes.push(message) },
    context: { sessionManager: { getSessionId: () => session, getBranch: () => [], getEntries: () => [] } },
  });
  const mailbox = new Mailbox(scope, {
    reply: (quote) => state.free && prompt.push(quote.passages[0].text) > 0,
    arrived: () => (state.arrivals = (state.arrivals ?? 0) + 1),
  });
  const leave = () => (scope.end(), mailbox.dispose());
  t.after(leave);
  return { leave, mailbox, notes, prompt, state };
}

test("an answer waits for the session it is meant for, however long that is closed and whoever listens meanwhile", async (t) => {
  const dir = tempDir(t);
  const asked = chat(t, dir, "chat.A");
  asked.mailbox.listen(true);
  asked.leave();
  // The same Pi goes on with another session, one of whose name is the beginning of the other's.
  const other = chat(t, dir, "chat");
  other.mailbox.listen();
  const aside = chat(t, dir, "aside");
  const sent = aside.mailbox.send("chat.A", answer("Marmalade."));
  assert.equal(await aside.mailbox.arrived(sent), false, "the side conversation hears that it has to wait");
  assert.deepEqual([asked.prompt, other.prompt], [[], []]);
  aside.mailbox.send("chat.A", answer("Marmalade."));
  const again = chat(t, dir, "chat.A");
  again.mailbox.listen();
  assert.equal(await aside.mailbox.arrived(sent), true);
  assert.deepEqual(again.prompt, ["Marmalade."]);
  assert.match(again.notes[0], /^At your prompt: the side conversation's answer · “Marmalade\.”$/);
  assert.deepEqual(other.prompt, []);
});

test("an answer is kept while the prompt holds a command, and the user hears of it once", async (t) => {
  const { mailbox, notes, prompt, state } = chat(t, tempDir(t), "chat");
  state.free = false;
  mailbox.listen(true);
  mailbox.send("chat", answer("First."));
  await until(() => notes.length === 1);
  assert.match(notes[0], /holds a command\. A passage comes to it once that is sent or cleared/);
  const sent = mailbox.send("chat", answer("Second."));
  mailbox.collect();
  assert.equal(await mailbox.arrived(sent), false);
  assert.equal(notes.length, 1);
  state.free = true;
  mailbox.collect();
  assert.equal(await mailbox.arrived(sent), true);
  assert.deepEqual(prompt, ["First.", "Second."]);
  state.free = false;
  mailbox.send("chat", answer("Third."));
  await until(() => notes.filter((note) => note.includes("holds a command")).length === 2, "a new one, a new notice");
});

test("a session that ends while the letters are read takes none of them, and nothing but letters counts", async (t) => {
  const dir = tempDir(t);
  const { leave, mailbox, prompt } = chat(t, dir, "chat");
  assert.equal(existsSync(join(dir, "pi-rich-content")), false);
  mailbox.listen();
  assert.equal(existsSync(join(dir, "pi-rich-content")), false, "who never asks aside gets no folder");
  const sent = mailbox.send("chat", answer("Yes."));
  const [folder] = readdirSync(join(dir, "pi-rich-content"));
  mailbox.listen();
  leave();
  assert.equal(await mailbox.arrived(sent), false);
  assert.deepEqual(prompt, []);
  const next = chat(t, dir, "chat");
  const file = (name) => join(dir, "pi-rich-content", folder, name);
  writeFileSync(file("torn.json"), '{"session":"chat","quote":');
  writeFileSync(file("aside.json.on-its-way"), JSON.stringify({ session: "chat", quote: answer("Not yet.") }));
  next.mailbox.listen();
  await until(() => next.prompt.length === 1);
  assert.deepEqual(next.prompt, ["Yes."]);
});

test("two readers claim each return once and keep the order of distinct returns", async (t) => {
  const dir = tempDir(t);
  const a = chat(t, dir, "A"),
    b = chat(t, dir, "A");
  const sent = ["first", "second", "third"];
  for (const text of sent) a.mailbox.send("A", answer(text));
  a.mailbox.listen(true);
  b.mailbox.listen(true);
  await until(() => a.prompt.length + b.prompt.length >= sent.length, "returns", 1200);
  assert.deepEqual([...a.prompt, ...b.prompt], sent);
});

test("a reader that dies with the queue claimed leaves its return for the next Pi", async (t) => {
  const dir = tempDir(t);
  const { mailbox, prompt } = chat(t, dir, "A");
  const sent = mailbox.send("A", answer("Keep this."));
  const { spawnSync } = await import("node:child_process");
  const kit = new URL("../../src/kit/json.ts", import.meta.url).href;
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      "import { editJsonFile } from " + JSON.stringify(kit) + ";editJsonFile(process.argv[1],()=>process.exit(77))",
      sent.file,
    ],
    { timeout: 5000, encoding: "utf8" },
  );
  assert.equal(child.status, 77, child.stderr);
  mailbox.listen();
  assert.ok(await mailbox.arrived(sent));
  assert.deepEqual(prompt, ["Keep this."]);
});

test("a reply that cannot be read does not hold back the others", async (t) => {
  const { mailbox, notes, prompt } = chat(t, tempDir(t), "chat");
  const { file } = mailbox.send("chat", answer("First."));
  writeFileSync(
    file,
    JSON.stringify({ old: { words: "of another version" }, ...JSON.parse(readFileSync(file, "utf8")) }),
  );
  mailbox.listen();
  await until(() => prompt.length === 1);
  assert.deepEqual(prompt, ["First."]);
  assert.match(notes[0], /could not be read/);
  assert.equal(existsSync(file), false);
});
