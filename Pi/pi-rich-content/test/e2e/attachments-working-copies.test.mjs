import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { textOf } from "../../../../scripts/pi/testkit/model.mjs";
import { TERMINAL_PLATFORM } from "../../../../scripts/pi/testkit/terminal.mjs";
import { paste, richPi } from "../support/pi.mjs";

test(
  "edit and write keep the attached originals, work on the same copy and leave project text editable",
  { skip: !TERMINAL_PLATFORM },
  async (t) => {
    const read = (path) => readFileSync(path, "utf8");
    let copy;
    const pi = await richPi(t, {
      respond: (_request, n) => {
        // Pi's edit tries a plain space when a model writes a non-breaking space in a path.
        if (n === 1)
          return {
            tool: "edit",
            args: {
              path: file.replace("report ", "report\u00a0"),
              edits: [{ oldText: "original", newText: "edited" }],
            },
          };
        if (n === 2) return "Working copy ready.";
        if (n === 3) return { tool: "write", args: { path: file, content: "approved" } };
        if (n === 4) return { tool: "write", args: { path: copy, content: "working" } };
        if (n === 5) return { tool: "write", args: { path: "inside.txt", content: "updated" } };
        return "Finished.";
      },
    });
    const file = join(pi.home, "report one.txt"),
      inside = join(pi.project, "inside.txt");
    writeFileSync(file, "original");
    writeFileSync(inside, "old");
    const ui = pi.terminal(t, { session: "working" });
    await ui.see("Fixture ready");
    ui.type("Review ");
    paste(ui, file + "\n" + inside);
    await ui.see("Review [File #1] [File #2]");
    assert.equal(existsSync(join(pi.agentDir, "pi-rich-content", "artifacts")), false);
    ui.key("Enter");
    await ui.see("Working copy ready.");
    const originalPrompt = textOf(pi.model.requests[0].messages.at(-1));
    const folder = join(pi.agentDir, "pi-rich-content", "artifacts", pi.session("working")[0].id);
    copy = /working copy at (.*?) instead\./.exec(textOf(pi.model.requests[1].messages.at(-1)))?.[1];
    assert.ok(copy?.startsWith(join(folder, "copies") + "/"));
    assert.ok(originalPrompt.includes(folder), originalPrompt);
    assert.ok(originalPrompt.includes(inside) && originalPrompt.includes(file));
    assert.ok(textOf(pi.model.requests[1].messages.at(-1)).includes(copy));
    assert.equal(read(file), "original");
    assert.equal(read(copy), "original");
    ui.send("Retry, then change the copy and update inside.txt.");
    await ui.see("Finished.");
    assert.ok(textOf(pi.model.requests[3].messages.at(-1)).includes(copy));
    assert.equal(read(file), "original");
    assert.equal(read(inside), "updated");
    assert.equal(read(copy), "working");
    assert.equal(existsSync(join(folder, "inside.txt")), false);
    await ui.exit();
  },
);
