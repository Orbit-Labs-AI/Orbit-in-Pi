import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { ENTRY_TYPE, originalsInHistory } from "../pi/history.mjs";

const dir = mkdtempSync(join(tmpdir(), "translator-pi-history-"));
after(() => rmSync(dir, { recursive: true, force: true }));

// Pi's editor keeps typed text; the stand-in records what each add puts in it.
class Editor {
  history = [];
  addToHistory(text) {
    this.history.push(text);
  }
}
// Pi refills the history from the stored rows (startup, pi -c, /tree, a switch).
class InteractiveMode {
  constructor(editor) {
    this.editor = editor;
  }
  renderSessionEntries(texts, options = {}) {
    if (options.populateHistory) for (const text of texts) this.editor.addToHistory(text);
  }
}
const refill = (editor, texts) => new InteractiveMode(editor).renderSessionEntries(texts, { populateHistory: true });
const record = (original, translated, submitted = translated) => ({
  type: "custom",
  customType: ENTRY_TYPE,
  data: { status: "translated", original, translated, submitted },
});

test("Pi's editor history maps refilled English rows back to the originals typed, and leaves submitted text as typed", () => {
  const originals = originalsInHistory(Editor, InteractiveMode);
  const wrapped = [Editor.prototype.addToHistory, InteractiveMode.prototype.renderSessionEntries];
  originalsInHistory(Editor, InteractiveMode); // A /reload installs no second wrapper.
  assert.deepEqual([Editor.prototype.addToHistory, InteractiveMode.prototype.renderSessionEntries], wrapped);
  originals.remember([
    record("请检查", "Please check.", "Please check.\n\nAnswer in Chinese."),
    { type: "message" },
    { type: "custom", customType: ENTRY_TYPE, data: { status: "failed", original: "失败了", translated: "Failed." } },
  ]);
  const editor = new Editor();
  refill(editor, ["Please check.\n\nAnswer in Chinese.", "Please check.", "Typed in English", "Failed."]);
  assert.deepEqual(editor.history, ["请检查", "请检查", "Typed in English", "Failed."]);
  // English the person submits that equals a translation stays as typed.
  editor.addToHistory("Please check.");
  assert.equal(editor.history.at(-1), "Please check.");
});

test("a reload after reinstallation keeps originals remembered by the previous editor", async (t) => {
  const key = Symbol.for("orbit-labs.translator.originals");
  const { createRecall } = await import("../shared/recall.mjs");
  globalThis[key] = { recall: createRecall(), refilling: 0 };
  t.after(() => {
    delete globalThis[key];
  });
  globalThis[key].recall.remember(record("读一下", "Read it.").data);
  class ReloadedEditor extends Editor {}
  class ReloadedMode extends InteractiveMode {}
  const { originalsInHistory } = await import("../pi/history.mjs?reload");
  originalsInHistory(ReloadedEditor, ReloadedMode);
  const editor = new ReloadedEditor();
  new ReloadedMode(editor).renderSessionEntries(["Read it."], { populateHistory: true });
  assert.deepEqual(editor.history, ["读一下"]);
});

test("an English row two originals share is left as stored, never guessed", () => {
  const originals = originalsInHistory(Editor, InteractiveMode);
  originals.remember([record("看一下", "Take a look."), record("瞧一瞧", "Take a look.")]);
  const editor = new Editor();
  refill(editor, ["Take a look."]);
  assert.deepEqual(editor.history, ["Take a look."]);
});

test("a session about to be switched to lends its records before Pi refills the history", () => {
  const originals = originalsInHistory(Editor, InteractiveMode);
  const file = join(dir, "target.jsonl");
  writeFileSync(
    file,
    [{ type: "session", id: "s" }, record("切换后的提示", "The prompt after the switch.")]
      .map((entry) => JSON.stringify(entry))
      .join("\n") + "\n",
  );
  originals.rememberFile(file);
  assert.doesNotThrow(() => originals.rememberFile(join(dir, "missing.jsonl")));
  assert.doesNotThrow(() => originals.rememberFile(undefined));
  const editor = new Editor();
  refill(editor, ["The prompt after the switch."]);
  assert.deepEqual(editor.history, ["切换后的提示"]);
});

test("an editor class without addToHistory is left alone", () => {
  class Plain {}
  assert.doesNotThrow(() => originalsInHistory(Plain).remember([record("请检查", "Please check.")]));
  assert.doesNotThrow(() => originalsInHistory(undefined));
  assert.equal(Object.hasOwn(Plain.prototype, "addToHistory"), false);
});

test("/tree and /fork to a translated prompt put its original in the editor in place of the stored English", async () => {
  const { originalsInEditor } = await import("../pi/history.mjs");
  class TreeEditor {
    setText(text) {
      this.text = text;
    }
  }
  const editor = originalsInEditor(TreeEditor);
  const wrapped = TreeEditor.prototype.setText;
  originalsInEditor(TreeEditor); // A /reload installs no second wrapper.
  assert.equal(TreeEditor.prototype.setText, wrapped);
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
  editor.arm(ctx, "user-1");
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
});
