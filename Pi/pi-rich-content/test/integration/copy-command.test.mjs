import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { tui } from "../support/host.mjs";
import { richSession } from "../support/session.mjs";

const ANSWER = [
  "Intro text.",
  "",
  "\\[",
  "\\int_0^1 x\\,dx",
  "\\]",
  "",
  "```python",
  "def f(x):",
  "    return x * 2",
  "```",
  "",
  "| a | b |",
  "|---|---|",
  "| 1 | 2 |",
  "",
  "```bash",
  "$$",
  "echo pid",
  "$$",
  "```",
].join("\n");

/** Clipboard writes go to an array: the native helper on macOS and Windows, a fake wl-copy elsewhere. */
async function fakeClipboard(t, temp) {
  const helper = tui.getNativeClipboard?.();
  if (helper?.setText) {
    const copied = [];
    t.mock.method(helper, "setText", async (text) => {
      copied.push(text);
    });
    return async () => copied;
  }
  const output = join(temp, "clipboard.txt");
  await writeFile(join(temp, "wl-copy"), `#!/bin/sh\ncat >> "${output}"\nprintf '\\0' >> "${output}"\n`);
  await chmod(join(temp, "wl-copy"), 0o755);
  const saved = { PATH: process.env.PATH, WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY };
  process.env.PATH = `${temp}:${process.env.PATH}`;
  process.env.WAYLAND_DISPLAY = "synthetic";
  t.after(() => {
    for (const [key, value] of Object.entries(saved))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
  });
  return async () => (await readFile(output, "utf8").catch(() => "")).split("\0").filter(Boolean);
}

test("/rich copy puts the chosen block on the clipboard, numbered in document order", async (t) => {
  const temp = await mkdtemp(join(tmpdir(), "pi-rich-content-copy-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const clipboard = await fakeClipboard(t, temp);
  const { manager, notifications, choices, copy, errors } = await richSession(t, temp);
  await copy("1");
  assert.match(notifications.at(-1).message, /No completed assistant answer/);
  manager.appendMessage({ role: "user", content: "Question", timestamp: Date.now() });
  manager.appendMessage({ role: "assistant", stopReason: "stop", content: [{ type: "text", text: ANSWER }] });
  await copy("1");
  await copy("2");
  await copy("last");
  choices.push("Table 1");
  await copy("");
  await copy("all");
  assert.deepEqual(await clipboard(), [
    "\\int_0^1 x\\,dx",
    "def f(x):\n    return x * 2",
    "$$\necho pid\n$$",
    "| a | b |\n|---|---|\n| 1 | 2 |",
    ANSWER,
  ]);
  assert.equal(notifications.at(-1).message, `Copied Whole answer · ${ANSWER.split("\n").length} lines.`);
  await copy("99");
  assert.equal(notifications.at(-1).level, "warning");
  assert.equal((await clipboard()).length, 5);
  assert.deepEqual(errors, []);
});
