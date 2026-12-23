import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { attach, promptEditor } from "../support/attachments.mjs";
import { sdk, tui } from "../support/host.mjs";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const theme = { fg: (_name, text) => text };

/** The prompt editor with Pi's real completion flow over a fixed file list, as `fd` would answer it. */
function fixture(t, { files, settings = {} }) {
  const cwd = tempDir(t);
  mkdirSync(join(cwd, "shots"));
  writeFileSync(join(cwd, "shots", "a b.png"), PNG);
  writeFileSync(join(cwd, "logo.png"), PNG);
  writeFileSync(join(cwd, "fake.png"), "text");
  writeFileSync(join(cwd, "main.ts"), "");
  const caps = tui.getCapabilities();
  tui.setCapabilities({ images: null, hyperlinks: true, trueColor: true });
  sdk.initTheme("dark", false);
  const editor = promptEditor();
  const notices = [],
    opened = [];
  const { attachments, ctx } = attach(cwd, editor, {
    settings,
    ui: { theme, notify: (message) => notices.push(message) },
    api: {
      exec: async (...args) => {
        opened.push(args);
        return { code: 0 };
      },
    },
  });
  t.after(() => {
    attachments.dispose();
    tui.setCapabilities(caps);
  });
  assert.equal(attachments.stats().problem, undefined);
  editor.setAutocompleteProvider({
    triggerCharacters: ["@"],
    async getSuggestions(lines, line, col) {
      const prefix = /@\S*$/.exec(lines[line].slice(0, col))?.[0];
      return prefix === undefined
        ? null
        : { prefix, items: files.map((value) => ({ value, label: value, trigger: "@" })) };
    },
    applyCompletion(lines, line, col, item, prefix) {
      const next = [...lines],
        at = col - prefix.length;
      next[line] = lines[line].slice(0, at) + item.value + " " + lines[line].slice(col);
      return { lines: next, cursorLine: line, cursorCol: at + item.value.length + 1 };
    },
  });
  /** Types `@` and takes the first file of the list. */
  const pick = async () => {
    editor.handleInput("@");
    await until(() => editor.isShowingAutocomplete(), "Pi opens the file list");
    editor.handleInput("\t");
  };
  const submit = (text) => attachments.input({ type: "input", text, source: "interactive" }, ctx);
  return { cwd, editor, attachments, pick, submit, notices, opened };
}

test("an image picked with @ becomes a chip that sends the picture and its path; undo brings the path back", async (t) => {
  const f = fixture(t, { files: ['@"shots/a b.png"'] });
  f.editor.setText("Look at ");
  await f.pick();
  assert.equal(f.editor.getText(), "Look at [Image #1] ");
  assert.equal(f.editor.getCursor().col, "Look at [Image #1] ".length);
  const sent = await f.submit(f.editor.getText().trim());
  assert.deepEqual(sent.images, [{ type: "image", data: PNG.toString("base64"), mimeType: "image/png" }]);
  assert.ok(
    sent.text.startsWith(`Look at [Image #1]\n\n[Image #1: ${join(f.cwd, "shots", "a b.png")}]\n[Attached files stay`),
  );
  f.editor.handleInput("\x1f");
  assert.equal(f.editor.getText(), 'Look at "shots/a b.png" ', "the plain path Pi inserted");
  f.editor.handleInput("\x1f");
  assert.equal(f.editor.getText(), "Look at @");
});

test("other files, files that only look like images, commands and the switched-off setting keep the plain path", async (t) => {
  for (const [value, text, settings] of [
    ["@main.ts", "See ", {}],
    ["@fake.png", "See ", {}],
    ["@logo.png", "/review ", {}],
    ["@logo.png", "!open ", {}],
    ["@logo.png", "See ", { "attachments.mentions": false }],
    ["@logo.png", "See ", { "attachments.enabled": false }],
  ]) {
    const f = fixture(t, { files: [value], settings });
    f.editor.setText(text);
    await f.pick();
    assert.equal(f.editor.getText(), `${text}${value.slice(1)} `, `${text}${value}`);
    f.attachments.dispose();
  }
});

test("sent chips open their file, show an image once, and never link a program", async (t) => {
  const f = fixture(t, { files: [] });
  const script = join(f.cwd, "run.command");
  writeFileSync(script, "#!/bin/sh\n");
  chmodSync(script, 0o755);
  const image = join(f.cwd, "logo.png"),
    file = join(f.cwd, "main.ts");
  const text = `Compare [Image #2] with [File #1] and [File #3]\n\n[File #1: ${file}]\n[File #3: ${script}]\n[Image #2: ${image}]`;
  f.attachments.messageStart({
    role: "user",
    content: [
      { type: "text", text },
      { type: "image", data: PNG.toString("base64"), mimeType: "image/png" },
    ],
  });
  const rows = new sdk.UserMessageComponent(text).render(120);
  const linkOf = (label) => {
    const row = rows.find((line) => tui.stripTerminalSequences(line).trim().startsWith(label));
    assert.ok(row, label);
    return tui.getOsc8LinkAtColumn(row, tui.stripTerminalSequences(row).indexOf(label));
  };
  assert.equal(linkOf("[Image #2] logo.png").split("#")[0], pathToFileURL(image).href);
  assert.equal(linkOf("[File #1] main.ts").split("#")[0], pathToFileURL(file).href);
  const privateLink = linkOf("[File #3] run.command");
  assert.match(privateLink, /^pi-rich:/, "it opens inside Pi only");
  assert.ok(f.attachments.openLink(privateLink, true), "a modified click never falls through to Pi's native opener");
  await until(() => f.notices.length, "the application reports why the program was not opened");
  assert.match(f.notices.at(-1), /was not opened/);
  assert.deepEqual(f.opened, []);
  const shown = rows.map(tui.stripTerminalSequences).join("\n");
  assert.equal(shown.match(/\[Image #2\]/g).length, 2, "once in the text and once as its caption");
  assert.match(shown, /3 attachments/);
});
