import assert from "node:assert/strict";
import { cpSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { readJson } from "../../../../scripts/pi/testkit/files.mjs";
import { packedTool } from "../../../../scripts/pi/testkit/packed.mjs";
import { e2e, hasFooter, piWithMetrics, PLUGIN } from "../support/pi.mjs";

test(
  "installed, set up in the settings panel, and uninstalled: what it recorded stays, and nothing else",
  e2e,
  async (t) => {
    const pi = await piWithMetrics(t, { tools: [] });
    const folder = join(pi.agentDir, "pi-metrics-package");
    cpSync(packedTool(PLUGIN), folder, { recursive: true });
    await pi.cli(["install", folder]);
    const ui = pi.terminal(t, { installed: true, session: "work", rows: 60 });
    await ui.see(hasFooter, "the footer");
    ui.send("Say something.");
    await ui.see("OUT 24");
    const data = join(pi.agentDir, "pi-metrics");
    assert.equal(readJson(join(data, "state.json")).version, readJson(join(PLUGIN, "package.json")).version);

    ui.send("/metrics settings");
    await ui.see(/Pi Metrics settings[^]*Footer/, "the settings panel");
    ui.key("Escape");
    await ui.see((screen) => !screen.includes("Pi Metrics settings"), "the panel closed");
    ui.type("/metrics set footer.en");
    await ui.see(/footer\.enabled/, "the setting is offered");
    ui.key("Tab");
    ui.type(" off");
    ui.key("Enter");
    await ui.see((screen) => screen.includes("footer.enabled = off") && !hasFooter(screen), "Pi's own footer at once");
    assert.deepEqual(readJson(join(data, "config.json")), { footer: { enabled: false }, schema: 1 });

    const session = readFileSync(pi.sessionFile("work"), "utf8");
    ui.send("/metrics uninstall");
    await ui.see(/Uninstall Pi Metrics\?/);
    ui.key("Enter");
    // Pi's reload clears the chat, and with it the notice of the uninstall.
    await ui.see((screen) => screen.includes("Reloaded") && !existsSync(data), "Pi without the package");
    assert.deepEqual(pi.settings.packages ?? [], []);
    assert.equal(readFileSync(pi.sessionFile("work"), "utf8"), session);
    await ui.exit();
    assert.equal(existsSync(data), false, "and does not come back when Pi ends");
  },
);
