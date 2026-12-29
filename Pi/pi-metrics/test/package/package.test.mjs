import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { discoverAndLoadExtensions } from "@earendil-works/pi-coding-agent";
import { npmPack } from "../../../../scripts/pi/pack.mjs";
import { readJson, tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { packedTool } from "../../../../scripts/pi/testkit/packed.mjs";
import { PLUGIN } from "../support/pi.mjs";

test("the tarball holds what runs, the documentation in both languages, and nothing else", () => {
  const files = npmPack(PLUGIN).files.map(({ path }) => path);
  const documents = ["README", "CHANGELOG"].flatMap((name) => [`${name}.md`, `${name}.zh-CN.md`]);
  const images = ["dark", "light"].flatMap((theme) => [
    ...["phone", "screen"].map((name) => `assets/${name}.${theme}.png`),
    ...["en", "zh-CN"].flatMap((lang) => ["rollups", "timing"].map((name) => `assets/${name}.${lang}.${theme}.svg`)),
  ]);
  const besides = files.filter((path) => !/^(?:src|dist)\//.test(path));
  assert.deepEqual(besides.toSorted(), ["LICENSE", "index.ts", "package.json", ...documents, ...images].toSorted());
  assert.ok(files.includes("src/agent-bridge.ts"), "other packages import the bridge from here");
  const { dependencies, bundleDependencies, bundledDependencies } = readJson(join(PLUGIN, "package.json"));
  assert.deepEqual([dependencies, bundleDependencies, bundledDependencies], [undefined, undefined, undefined]);
});

test("Pi loads the package as npm installs it", async (t) => {
  const index = join(packedTool(PLUGIN), "index.ts");
  const { errors, extensions } = await discoverAndLoadExtensions([index], tempDir(t), tempDir(t));
  assert.deepEqual(errors, []);
  const [{ commands, flags, tools }, ...more] = extensions;
  assert.deepEqual(
    [[...commands.keys()], [...flags.keys()], tools.size, more.length],
    [["metrics"], ["metrics-no-footer", "metrics-summary"], 0, 0],
  );
});
