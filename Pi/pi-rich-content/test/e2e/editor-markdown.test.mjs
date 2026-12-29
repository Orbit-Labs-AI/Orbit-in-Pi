import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { readJson } from "../../../../scripts/pi/testkit/files.mjs";
import { textOf } from "../../../../scripts/pi/testkit/model.mjs";
import { PiSandbox } from "../../../../scripts/pi/testkit/sandbox.mjs";

const plugin = fileURLToPath(new URL("../..", import.meta.url));
/** The shortcut for the source, as a terminal with Kitty's keyboard protocol sends it. */
const SOURCE_KEY = process.platform === "darwin" ? "\x1b[115;6u" : "\x1b[115;7u";
const NEWLINE = "C-j";
/** A key shows at once; what takes longer than this is not coming. */
const PATIENCE_MS = 8000;

/** The rows of the input field: what stands between the last two borders. */
function fieldOf(view) {
  const rows = view.split("\n");
  const bottom = rows.findLastIndex((row) => /^──.*──$/.test(row));
  const top = rows.findLastIndex((row, index) => index < bottom && /^──.*──$/.test(row));
  return rows.slice(top + 1, bottom);
}

test(
  "a draft is written, restructured in its middle and sent, and shows as it will look",
  { timeout: 60_000 },
  async (t) => {
    const pi = await PiSandbox.create(t, { tools: [plugin], respond: () => "Received." });
    mkdirSync(join(pi.project, "docs"));
    writeFileSync(join(pi.project, "docs", "plan.md"), "# Plan");
    // Pi looks for files with fd, which not every machine has.
    pi.program(
      "fd",
      `#!/bin/sh\n[ "$1" = --version ] && { echo 'fd 10.0.0'; exit 0; }\nprintf 'docs/\\ndocs/plan.md\\n'\n`,
    );
    const ui = pi.terminal(t, { columns: 90, rows: 60, session: "draft" });
    const field = async (expected, what) => {
      const shows = (view) => fieldOf(view).join("\n") === expected.join("\n");
      await ui.see(shows, `${what}:\n${expected.join("\n")}`, PATIENCE_MS);
    };
    await ui.see(/fixture/i, "the local model is ready");

    ui.type("## Tasks for **today**");
    ui.key(NEWLINE);
    ui.type("1. read the _old_ code");
    ui.key(NEWLINE);
    ui.type("write 新的 one and test it");
    await field(
      ["Tasks for today", "1. read the old code", "2. write 新的 one and test it"],
      "the list goes on by itself",
    );

    // Back into the item: the words behind the cursor become the next one.
    for (let step = 0; step < 12; step++) ui.key("Left");
    ui.key(NEWLINE);
    await field(["Tasks for today", "1. read the old code", "2. write 新的 one", "3. and test it"], "an item is split");
    ui.key("Tab");
    await field(
      ["Tasks for today", "1. read the old code", "2. write 新的 one", "   1. and test it"],
      "an item is moved in",
    );
    ui.key("BTab");
    await field(["Tasks for today", "1. read the old code", "2. write 新的 one", "3. and test it"], "and out again");
    ui.key("Up", "Up", "End", NEWLINE);
    ui.type("**measure** it");
    const rows = ["Tasks for today", "1. read the old code", "2. measure it", "3. write 新的 one", "4. and test it"];
    await field(rows, "the items below count on");

    // Through the whole draft: only the row with the cursor shows marks, and no row moves.
    ui.key("Up", "Up");
    await field(["Tasks for **today**", ...rows.slice(1)], "the marks of the word above show");
    ui.key("Home");
    await field(["## Tasks for today", ...rows.slice(1)], "the sign of the heading shows instead");
    ui.key("Down", "End", "M-Left", "Left", "Left");
    await field([rows[0], "1. read the _old_ code", ...rows.slice(2)], "and those of the next one");
    ui.clickOn("measure");
    await field([...rows.slice(0, 2), "2. **measure** it", ...rows.slice(3)], "a click opens the word it hits");

    // A path is completed in the middle of the list.
    ui.key("End");
    ui.type(" with @doc");
    await ui.see(/(?:^|\s)docs\/(?:\s|$)/m, "the docs folder in the completion list");
    ui.key("Tab");
    ui.type(" ");
    await field([...rows.slice(0, 2), "2. measure it with docs/", ...rows.slice(3)], "the folder is in the item");
    ui.key("BSpace");

    ui.key("Enter");
    await ui.see("Received.");
    const sent = pi.model.requests.at(-1).messages.findLast((message) => message.role === "user");
    assert.equal(
      textOf(sent),
      "## Tasks for **today**\n1. read the _old_ code\n2. **measure** it with docs/\n3. write 新的 one\n4. and test it",
    );
    await ui.exit();
  },
);

test(
  "the shortcut shows the source until it is pressed again, also in the next session",
  { timeout: 60_000 },
  async (t) => {
    const pi = await PiSandbox.create(t, { tools: [plugin], respond: () => "Received." });
    const saved = () => readJson(join(pi.agentDir, "pi-rich-content", "config.json"));
    let ui = pi.terminal(t, { columns: 90, rows: 50 });
    await ui.see(/fixture/i);
    ui.type("- **one**, two");
    await ui.see(/for source ──/, "the border names the key");
    await ui.see((view) => fieldOf(view)[0] === "• one, two");
    ui.type(SOURCE_KEY);
    await ui.see((view) => fieldOf(view)[0] === "- **one**, two");
    await ui.see(/source · .* to render ──/, "the border says so");
    ui.key("Home", "Right", "End");
    ui.type(" three");
    await ui.see((view) => fieldOf(view)[0] === "- **one**, two three", 5);
    assert.equal(saved().input.mode, "source");
    ui.key("C-c");
    await ui.see((view) => fieldOf(view)[0] === "");
    await ui.exit();

    ui = pi.terminal(t, { columns: 90, rows: 50 });
    await ui.see(/fixture/i);
    ui.type("# Still source, yes");
    await ui.see((view) => fieldOf(view)[0] === "# Still source, yes");
    ui.type(SOURCE_KEY);
    await ui.see(
      (view) => fieldOf(view)[0] === "# Still source, yes" && /for source ──/.test(view),
      "the heading at the cursor",
    );
    ui.key(NEWLINE);
    await ui.see((view) => fieldOf(view)[0] === "Still source, yes");
    ui.key("C-c");
    await ui.see((view) => fieldOf(view)[0] === "");
    await ui.exit();
  },
);
