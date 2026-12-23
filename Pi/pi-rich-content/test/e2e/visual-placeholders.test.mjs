import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PiSandbox } from "../../../../scripts/pi/testkit/sandbox.mjs";
import { plainPng } from "../support/visual-fixtures.mjs";

const tool = fileURLToPath(new URL("../..", import.meta.url));
for (const [setting, terminal] of [
  ["off", "ghostty"],
  ["on", "WezTerm"],
]) {
  test(
    "render.placeholders " + setting + " overrides " + terminal + " detection for prose and local pictures",
    { timeout: 30000 },
    async (t) => {
      const pi = await PiSandbox.create(t, {
        tools: [tool],
        env: { PI_IMAGE_PROTOCOL: "kitty", TERM_PROGRAM: terminal },
        files: { "pi-rich-content/config.json": { schema: 4, render: { placeholders: setting } } },
        respond: () => "Math $x^2$.\n\n![picture](./image.png)\n\nEnd.",
      });
      writeFileSync(join(pi.project, "image.png"), plainPng(120, 70));
      const ui = pi.terminal(t, { mode: "regular", columns: 130, rows: 56 });
      await ui.see(/fixture/i);
      ui.send("Show the example");
      const output = await ui.see(/to zoom/);
      assert.match(output, setting === "on" ? /Fit · .*to zoom/ : /ANSI preview · .*to zoom/);
      if (setting === "off") assert.ok(!output.includes("\u{10eeee}"));
      else await ui.see(/Math .*\u{10eeee}/u);
      await ui.exit();
    },
  );
}
