import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { packEntry } from "../../../../scripts/pi/pack.mjs";
import { installer, interactive, releases } from "../../../../scripts/pi/test/release-server.mjs";
import { readJson, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { packedTool } from "../../../../scripts/pi/testkit/packed.mjs";
import { TERMINAL_PLATFORM } from "../../../../scripts/pi/testkit/terminal.mjs";
import { changelog } from "../support/starts.mjs";

const PLUGIN = fileURLToPath(new URL("../support/plugin", import.meta.url));
const options = { skip: !TERMINAL_PLATFORM && "terminal checks need macOS or Linux", timeout: 90_000 };
const NAME = "@orbit-labs-ai/pi-kit-sample";
const VERSIONS = ["0.1.12", "0.1.11", "0.1.3", "0.1.0"];

/** The packed plugin in several releases, on a registry of this machine. */
async function published(t) {
  const folder = tempDir(t);
  const registry = await releases(t, folder, NAME);
  const release = (version) => {
    const cwd = tempDir(t);
    cpSync(packedTool(PLUGIN), cwd, { recursive: true });
    writeFiles(cwd, {
      "package.json": { ...readJson(join(cwd, "package.json")), version },
      "CHANGELOG.md": changelog(VERSIONS.slice(VERSIONS.indexOf(version))),
    });
    const pack = ["pack", "--ignore-scripts", "--json", "--pack-destination", folder];
    registry.add(packEntry(execFileSync("npm", pack, { cwd, encoding: "utf8" })));
  };
  return { registry, release };
}

test(
  "whichever way an update comes, the next new session shows what is new since the version before, once",
  options,
  async (t) => {
    const { registry, release } = await published(t);
    const pi = await installer(t, { npm_config_registry: registry.url });
    const start = async (act) => {
      const ui = interactive(t, pi, { rows: 100 });
      const view = await ui.see("sample is ready");
      await act?.(ui);
      await ui.exit();
      return [...view.matchAll(/pi-kit-sample (\d+\.\d+\.\d+) —/g)].map(([, version]) => version);
    };
    release("0.1.0");
    await pi.cli(["install", `npm:${NAME}@0.1.0`]);
    assert.deepEqual(await start(), [], "a first installation");
    release("0.1.3");
    await pi.cli(["install", `npm:${NAME}@0.1.3`]);
    assert.deepEqual([await start(), await start()], [["0.1.3"], []], "by hand");
    release("0.1.11");
    const updated = await start(async (ui) => {
      ui.send("/sample update");
      await ui.see(/Update Kit Sample 0\.1\.3 → 0\.1\.11\?/);
      ui.key("Enter");
      await ui.see("Reloaded. Kit Sample 0.1.11 is installed.");
    });
    assert.deepEqual([updated, pi.settings.packages], [[], [`npm:${NAME}@0.1.11`]]);
    assert.deepEqual([await start(), await start()], [["0.1.11"], []], "by the plugin's own command");
    await pi.cli(["install", `npm:${NAME}`]);
    assert.deepEqual(await start(), [], "the same release without its version");
    release("0.1.12");
    await pi.cli(["update", "--extensions"]);
    assert.deepEqual([await start(), await start()], [["0.1.12"], []], "by Pi");
  },
);
