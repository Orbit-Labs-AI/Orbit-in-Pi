import assert from "node:assert/strict";
import { cpSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { walk } from "../../../../scripts/pi/imports.mjs";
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
    const source = "pkg-" + "with-a-long-name-".repeat(6);
    const folder = join(pi.agentDir, source);
    cpSync(packedTool(PLUGIN), folder, { recursive: true });
    await pi.cli(["install", folder]);
    assert.deepEqual(pi.settings.packages, [source]);
    const ui = pi.terminal(t, { installed: true, session: "kit" });
    await ui.see("sample is ready");
    for (const file of walk(folder))
      if (/\.(?:ts|cjs)$/.test(file)) writeFileSync(file, 'throw new Error("different release");');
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
    ui.resize(32, 10);
    ui.send("/sample uninstall");
    const first = await ui.see(/Uninstall Kit Sample\?/);
    assert.doesNotMatch(first, /afterwards\./);
    ui.key("Enter");
    const next = await ui.see(/removed|afterwards\./, "the next page, not an answer");
    assert.ok(existsSync(data) && next.includes("Esc No"), next);
    ui.key("Escape");
    await ui.see((view) => !view.includes("Uninstall Kit Sample?"), "the question closed");
    ui.send("/sample uninstall");
    await ui.see("Enter read on");
    ui.key("End");
    await ui.see(/afterwards\.[^]*Enter Yes/);
    ui.resize(80, 24);
    await ui.see(/Uninstall Kit Sample\?[^]*Delete[^]*Enter Yes[^]*changed sample.on/);
    ui.clickOn("Enter Yes");
    await ui.see("Reloaded. Kit Sample was removed.", "what was done, after the reload that clears the chat");
    assert.ok(!ui.screen.includes("sample is ready") && !existsSync(data), "Pi goes on without it");
    assert.deepEqual(pi.settings.packages ?? [], []);
    await ui.exit();
  },
);

test(
  "a panel in the real Pi leaves the footer free, opens by a click, and follows the size of the terminal",
  options,
  async (t) => {
    const pi = await PiSandbox.create(t);
    const folder = join(pi.agentDir, "pkg");
    cpSync(packedTool(PLUGIN), folder, { recursive: true });
    await pi.cli(["install", folder]);
    const ui = pi.terminal(t, { installed: true, session: "kit-panel", columns: 80, rows: 40 });
    await ui.see("sample is ready");
    ui.send("/sample notes");
    await ui.see(/─ Notes ─+ 1\/20 ──/);
    const place = (text) => ui.rows.findIndex((row) => row.includes(text));
    await ui.see(
      () => place("sample is ready") > place("Esc close") && place("Esc close") > 0,
      "the footer below the panel",
    );
    ui.clickOn("note 7");
    await ui.see(/─ note 7 ─[^]*end of 7\./, "the whole note");
    ui.resize(40, 12);
    await ui.see(
      () => ui.rows[0].startsWith("─ note 7") && place("sample is ready") < 0,
      "all rows of a small terminal",
    );
    assert.equal(place("end of 7."), -1);
    ui.key("End");
    await ui.see(() => place("end of 7.") > 0, "its end");
    ui.clickOn("Esc");
    await ui.see(() => ui.rows.some((row) => row.startsWith("› note 7")), "the list at the same place");
    ui.key("Down");
    await ui.see(/› note 8/);
    ui.type("p");
    await ui.see("picked note 8");
    await ui.see((view) => !view.includes("─ Notes"), "Pi's own screen");
    ui.send("/sample notes");
    await ui.see(/─ Notes ─/);
    ui.key("Escape");
    await ui.see("picked nothing");
    await ui.exit();
  },
);

test("in Pi's regular mode a panel works by keys and leaves no trace", options, async (t) => {
  const pi = await PiSandbox.create(t);
  const folder = join(pi.agentDir, "pkg");
  cpSync(packedTool(PLUGIN), folder, { recursive: true });
  await pi.cli(["install", folder]);
  const ui = pi.terminal(t, { mode: "regular", installed: true, session: "kit-regular", columns: 60, rows: 24 });
  await ui.see("sample is ready");
  ui.send("/sample notes");
  await ui.see(/─ Notes ─+ 1\/20 ──/);
  ui.key("End", "Right");
  await ui.see(/─ note 19 ─/);
  ui.resize(40, 15);
  await ui.see(() => ui.rows[0].startsWith("─ note 19"), "the smaller screen");
  ui.key("End");
  const seesEnd = () => ui.rows.some((row) => row.includes("end of 19."));
  await ui.see(seesEnd, "the end");
  ui.resize(32, 10);
  await ui.see(() => ui.rows.at(-2).startsWith("  Esc back") && seesEnd(), "the end is still in view");
  ui.key("Escape");
  await ui.see(/› note 19/);
  ui.key("Escape");
  await ui.see("picked nothing");
  await ui.see(() => !ui.rows.some((row) => /─ Notes|note 1/.test(row)), "nothing of it stays on the screen");
  await ui.exit();
});
