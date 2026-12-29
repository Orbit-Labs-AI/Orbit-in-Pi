import assert from "node:assert/strict";
import test from "node:test";
import { ENTRY_TYPE, originalsInEditor, originalsInHistory, steerLatePrompts } from "../pi/history.mjs";

class Editor {
  history = [];
  addToHistory(text) {
    this.history.push(text);
  }
}
class InteractiveMode {
  editor = new Editor();
  renderSessionEntries(entries, options = {}) {
    if (options.populateHistory)
      for (const { message } of entries) if (message?.role === "user") this.editor.addToHistory(message.content);
  }
}
const row = (id, content) => ({ id, type: "message", message: { role: "user", content } });
const record = (userMessageId, original, translated) => ({
  type: "custom",
  customType: ENTRY_TYPE,
  data: { userMessageId, status: "translated", original, translated },
});

test("history follows delivered row IDs, even for the same English, across a switch and a reload", async () => {
  const first = originalsInHistory(Editor, InteractiveMode);
  const wrapped = [Editor.prototype.addToHistory, InteractiveMode.prototype.renderSessionEntries];
  const view = new InteractiveMode();
  view.renderSessionEntries(
    [
      row("a", "Please check."),
      record("a", "请检查", "Please check."),
      row("b", "Please check."),
      row("c", "Please check."),
      record("c", "查一下", "Please check."),
      row("d", "Read [PDF #1]\n\n[PDF #1: /资料/一.pdf]"),
      record("d", "读 [PDF #1]", "Read [PDF #1]"),
    ],
    { populateHistory: true },
  );
  view.editor.addToHistory("Please check.");
  assert.deepEqual(view.editor.history, ["请检查", "Please check.", "查一下", "读 [PDF #1]", "Please check."]);
  const reloaded = await import("../pi/history.mjs?reload");
  const next = reloaded.originalsInHistory(Editor, InteractiveMode);
  assert.notEqual(Editor.prototype.addToHistory, wrapped[0]);
  assert.notEqual(InteractiveMode.prototype.renderSessionEntries, wrapped[1]);
  first.dispose();
  view.renderSessionEntries([row("a", "Please check."), record("a", "重载后", "Please check.")], {
    populateHistory: true,
  });
  assert.equal(view.editor.history.at(-1), "重载后");
  view.renderSessionEntries([row("a", "Please check.")], { populateHistory: true });
  assert.equal(view.editor.history.at(-1), "Please check.", "previous session cannot lend an original");
  next.dispose();
});

test("Rich Content keeps distinct quotations for otherwise identical reply comments", () => {
  const adapter = originalsInHistory(Editor, InteractiveMode);
  const view = new InteractiveMode();
  const prompts = ["the first", "the other"].map((text) => `[Reply #1] to the page:\n\n> ${text}\n\nWhy?`);
  const entries = prompts.flatMap((text, i) => [
    row(String(i), text),
    record(String(i), "[Reply #1] 为什么？", "[Reply #1] Why?"),
  ]);
  adapter.keepExpanded = (text) => text.startsWith("[Reply #1] to ");
  view.renderSessionEntries(entries, { populateHistory: true });
  assert.deepEqual(view.editor.history, prompts);
  adapter.keepExpanded = undefined;
  view.renderSessionEntries(entries, { populateHistory: true });
  assert.deepEqual(view.editor.history.slice(-2), ["[Reply #1] 为什么？", "[Reply #1] 为什么？"]);
});

test("a legacy card without a row ID supplies an original only when unambiguous", () => {
  originalsInHistory(Editor, InteractiveMode);
  const view = new InteractiveMode();
  view.renderSessionEntries(
    [
      row("a", "Take a look."),
      record(undefined, "看一下", "Take a look."),
      record(undefined, "瞧一瞧", "Take a look."),
      row("b", "Read it."),
      record(undefined, "读一下", "Read it."),
    ],
    { populateHistory: true },
  );
  assert.deepEqual(view.editor.history, ["Take a look.", "读一下"]);
});

test("a missing or unfamiliar private queue stays untouched; a rejected prompt returns to the editor", async () => {
  const adapter = originalsInHistory(Editor, InteractiveMode);
  const view = new InteractiveMode();
  const errors = [];
  view.sessionManager = {};
  const ctx = { sessionManager: view.sessionManager, ui: { getEditorText: () => "draft" } };
  view.session = {
    prompt: async () => {
      throw new Error("compacting");
    },
  };
  view.showError = (error) => errors.push(error);
  view.editor.setText = (text) => {
    view.draft = text;
  };
  view.renderSessionEntries([]);
  assert.deepEqual(adapter.held(ctx), []);
  view.pendingUserInputs = [{ bad: true }];
  adapter.steer(ctx);
  assert.deepEqual(view.pendingUserInputs, [{ bad: true }]);
  view.pendingUserInputs = ["Next"];
  adapter.steer(ctx);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(view.draft, "Next\n\ndraft");
  assert.deepEqual(errors, ["compacting"]);
  class Plain {}
  assert.doesNotThrow(() => originalsInHistory(Plain));
  assert.equal(Object.hasOwn(Plain.prototype, "addToHistory"), false);
});

test("only what the user types may join a run that started meanwhile, and a reload leaves no hook behind", () => {
  class Session {
    constructor(mode) {
      this.extensionRunner = { createContext: () => ({ mode }) };
    }
    prompt(_text, options) {
      return options;
    }
  }
  const native = Session.prototype.prompt;
  const first = steerLatePrompts(Session);
  const shown = new Session("tui");
  assert.deepEqual(shown.prompt("typed", { images: [] }), { streamingBehavior: "steer", images: [] });
  assert.deepEqual(shown.prompt("typed", { streamingBehavior: "followUp" }), { streamingBehavior: "followUp" });
  assert.deepEqual(shown.prompt("sent", { source: "extension" }), { source: "extension" });
  assert.equal(new Session("print").prompt("typed"), undefined, "a script has to see that its prompt was refused");
  const next = steerLatePrompts(Session);
  first();
  assert.equal(
    shown.prompt("typed").streamingBehavior,
    "steer",
    "the end of an older load leaves the hook of the next",
  );
  next();
  assert.equal(Session.prototype.prompt, native);
});

test("/tree and /fork to a translated prompt put its original in the editor in place of the stored English", async () => {
  class TreeEditor {
    setText(text) {
      this.text = text;
    }
    getText() {
      return this.text;
    }
  }
  const native = TreeEditor.prototype.setText;
  const first = originalsInEditor(TreeEditor);
  const wrapped = TreeEditor.prototype.setText;
  const card = {
    type: "custom",
    customType: ENTRY_TYPE,
    data: {
      status: "translated",
      original: "请检查",
      translated: "Please check.",
      submitted: "Please check.\n\nAnswer in Chinese.",
      userMessageId: "user-1",
    },
  };
  const ctx = { sessionManager: { getEntries: () => [card] } };
  const box = new TreeEditor();
  first.arm(ctx, "user-1");
  const editor = (await import("../pi/history.mjs?reload")).originalsInEditor(TreeEditor);
  assert.notEqual(TreeEditor.prototype.setText, wrapped);
  first.dispose();
  box.setText("Please check.\n\nAnswer in Chinese.");
  assert.equal(box.text, "Please check.\n\nAnswer in Chinese.", "Nothing changes before Pi has moved");
  editor.moved(); // session_tree, or session_start for a fork
  box.setText("Please check.\n\nAnswer in Chinese."); // What Pi then sets.
  assert.equal(box.text, "请检查");
  box.setText("Please check.\n\nAnswer in Chinese.");
  assert.equal(box.text, "Please check.\n\nAnswer in Chinese.", "Once only");
  // Other text Pi or an extension sets first disarms it, and another row arms nothing.
  editor.arm(ctx, "user-1");
  editor.moved();
  box.setText("");
  box.setText("Please check.\n\nAnswer in Chinese.");
  assert.equal(box.text, "Please check.\n\nAnswer in Chinese.");
  editor.arm(ctx, "user-2");
  editor.moved();
  box.setText("Please check.\n\nAnswer in Chinese.");
  assert.equal(box.text, "Please check.\n\nAnswer in Chinese.");
  // Prompts that came back unsent follow the message Pi puts there, or stand alone after /clone.
  for (const [entry, given, shown] of [
    ["user-1", "Please check.\n\nAnswer in Chinese.", "请检查\n\n还没发出"],
    ["user-2", "", "还没发出"],
  ]) {
    editor.arm(ctx, entry, "还没发出");
    editor.moved();
    box.setText(given);
    assert.equal(box.text, shown);
  }
  editor.dispose();
  assert.equal(TreeEditor.prototype.setText, native);
});
