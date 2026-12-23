import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { stripVTControlCharacters as strip } from "node:util";
import { discoverBrowser } from "../../src/host/browser-path.mjs";
import { sdkFile, tui } from "../support/host.mjs";
import { richSession } from "../support/session.mjs";

test("the loaded extension draws a demo Mermaid diagram with the installed browser", async (t) => {
  assert.ok(
    await discoverBrowser().catch(() => undefined),
    "Install Chrome or Chromium: the e2e lane draws Mermaid in a real browser.",
  );
  const temp = await mkdtemp(join(tmpdir(), "pi-rich-content-mermaid-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const oldCaps = tui.getCapabilities();
  tui.setCapabilities({ images: "kitty", trueColor: true, hyperlinks: false });
  t.after(() => tui.setCapabilities(oldCaps));
  const { manager, rich, session } = await richSession(t, temp);
  await rich("demo blocks");
  const entry = manager
    .getBranch()
    .find((item) => item.type === "custom" && item.customType === "orbit.rich-content.block-demo");
  assert.ok(entry);
  const { CustomEntryComponent } = await import(sdkFile("modes/interactive/components/custom-entry.js").href);
  const cards = new CustomEntryComponent(entry, session.extensionRunner.getEntryRenderer(entry.customType));
  let text = "";
  for (let attempt = 0; attempt < 600; attempt++) {
    text = cards.render(80).map(strip).join("\n");
    if (!/drawing…/.test(text)) break;
    await pause(25);
  }
  assert.match(text, /Mermaid/);
  assert.doesNotMatch(text, /not shown|Mermaid · source|renderer failed/);
  assert.match(text, /ANSI preview|Fit/);
});
