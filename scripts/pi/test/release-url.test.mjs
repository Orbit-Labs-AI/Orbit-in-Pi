import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { npmPack } from "../pack.mjs";
import { installer, interactive, nextRelease, releases } from "./release-server.mjs";
import { HARNESS, readJson, tempDir } from "./support.mjs";

test("Pi finds the installed release tarball by package name, not by URL alone", { timeout: 60_000 }, async (t) => {
  const destination = tempDir(t);
  const dir = join(HARNESS, "../../Pi/pi-metrics");
  const entry = npmPack(dir, { destination });
  const server = await releases(t, destination, entry.name);
  const url = server.add(entry);
  const create = () => installer(t, { npm_config_registry: server.url });
  const help = async (pi) => (await pi.cli(["--offline", "--no-mcp", "--help"])).stdout;

  const bare = await create();
  await bare.cli(["install", "npm:" + url]);
  assert.doesNotMatch(await help(bare), /--metrics-summary/);
  assert.doesNotMatch((await bare.cli(["list"])).stdout, /node_modules/);
  await assert.rejects(bare.cli(["update", "npm:" + url]), /\.tgz@latest/);

  const pi = await create();
  const source = "npm:" + entry.name + "@" + url;
  await pi.cli(["install", source]);
  assert.match(await help(pi), /--metrics-summary/);
  const root = join(pi.agentDir, "npm/node_modules", entry.name);
  const list = (await pi.cli(["list"])).stdout;
  assert.ok(list.includes(source) && list.includes(root), list);
  await pi.cli(["update", "--extensions"]);
  assert.equal(readJson(join(root, "package.json")).version, entry.version);
  assert.deepEqual(pi.settings.packages, [source]);

  const ui = interactive(t, pi);
  await ui.see("TTFT");
  ui.send("/metrics update");
  await ui.see("Pi Metrics " + entry.version + " is up to date.");
  const newer = nextRelease(t, dir, destination);
  server.add(newer);
  await pi.cli(["update", source]);
  ui.send("/metrics update");
  await ui.see("Update Pi Metrics " + entry.version + " → " + newer.version);
  ui.key("Enter");
  await ui.see("Update failed: Pi did not install");
  await ui.exit();
  assert.equal(readJson(join(root, "package.json")).version, entry.version);
  assert.deepEqual(pi.settings.packages, [source]);
});
