import assert from "node:assert/strict";
import { cpSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readJson } from "../../../../scripts/pi/testkit/files.mjs";
import { packedTool } from "../../../../scripts/pi/testkit/packed.mjs";
import { PiSandbox } from "../../../../scripts/pi/testkit/sandbox.mjs";
import { TERMINAL_PLATFORM } from "../../../../scripts/pi/testkit/terminal.mjs";

const PLUGIN = fileURLToPath(new URL("../support/plugin", import.meta.url));
const options = { skip: !TERMINAL_PLATFORM && "terminal checks need macOS or Linux", timeout: 60_000 };

test(
  "a packed plugin on the kit sets itself up, changes settings from the command and the panel, and uninstalls itself",
  options,
  async (t) => {
    const pi = await PiSandbox.create(t);
    const folder = join(pi.agentDir, "pkg");
    cpSync(packedTool(PLUGIN), folder, { recursive: true });
    await pi.cli(["install", folder]);
    assert.deepEqual(pi.settings.packages, ["pkg"]);
    const ui = pi.terminal(t, { installed: true, session: "kit" });
    await ui.see("sample is ready");
    for (const name of ["settings/panel", "lifecycle/uninstall", "lifecycle/registrations"])
      writeFileSync(join(folder, "src/kit", name + ".ts"), 'throw new Error("different release");');
    const data = join(pi.agentDir, "pi-kit-sample");
    assert.equal(readJson(join(data, "state.json")).version, "0.0.1");
    ui.type("/sample set sample.side l");
    await ui.see(/left/, "the value is offered");
    ui.key("Tab", "Enter");
    await ui.see("changed sample.side");
    ui.send("/sample");
    await ui.see(/Kit Sample settings[^]*Sample · Switch[^]*on/, "the settings panel");
    ui.key("Enter");
    await ui.see("changed sample.on");
    ui.key("Escape");
    await ui.see((view) => !view.includes("Kit Sample settings"), "the panel closed");
    assert.deepEqual(readJson(join(data, "config.json")), { sample: { side: "left", on: false }, schema: 1 });
    ui.send("/sample uninstall");
    await ui.see(/Uninstall Kit Sample\?/);
    ui.key("Enter");
    await ui.see(/Kit Sample was removed/);
    await ui.see((view) => !view.includes("sample is ready") && !existsSync(data), "Pi reloaded without it");
    assert.deepEqual(pi.settings.packages ?? [], []);
    await ui.exit();
  },
);
