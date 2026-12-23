import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { readJson } from "../../../../scripts/pi/testkit/files.mjs";
import { textOf } from "../../../../scripts/pi/testkit/model.mjs";
import { PiSandbox } from "../../../../scripts/pi/testkit/sandbox.mjs";
import { TERMINAL_PLATFORM } from "../../../../scripts/pi/testkit/terminal.mjs";
import { toolDir, richPi } from "../support/pi.mjs";

test(
  "bare /rich shows diagnostics without adding a turn; the switch and setup work from the real prompt",
  { skip: !TERMINAL_PLATFORM },
  async (t) => {
    const pi = await richPi(t);
    const ui = pi.terminal(t, { columns: 120, rows: 45 });
    await ui.see("Fixture ready");
    ui.send("/rich");
    await ui.see("Pi Rich Content · Status", "status", 4000);
    ui.type("d");
    await ui.see("Pi Rich Content · Diagnostics", "details", 4000);
    ui.key("q");
    await ui.see((view) => !view.includes(" · Diagnostics"), "status closes");
    ui.send("/rich off");
    await ui.see("Pi Rich Content is off.");
    const config = join(pi.agentDir, "pi-rich-content", "config.json");
    assert.equal(readJson(config).general.enabled, false);
    ui.send("/rich set enabled on");
    await ui.see("general.enabled = on", "the previous key still works", 4000);
    ui.send("/rich setup");
    await ui.see("Math path:", "setup reports only", 4000);
    assert.equal(pi.model.requests.length, 0);
    await ui.exit();
  },
);

test("a packed noninteractive Pi keeps its tools and its system prompt free of the TUI", async (t) => {
  const pi = await PiSandbox.create(t, { tools: [toolDir], respond: () => "command output" });
  const { stdout } = await pi.run(["-p", "Hello"]);
  assert.equal(stdout.trim(), "command output");
  const request = pi.model.requests[0];
  assert.ok(!request.tools.some((tool) => tool.function.name === "artifact"));
  assert.doesNotMatch(textOf(request.messages[0]), /Write mathematics as LaTeX/);
});
