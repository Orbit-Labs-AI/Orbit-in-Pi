import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { discoverAndLoadExtensions } from "@earendil-works/pi-coding-agent";
import { npmPack } from "../../../../scripts/pi/pack.mjs";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { packedTool } from "../../../../scripts/pi/testkit/packed.mjs";
import { PLUGIN } from "../support/pi.mjs";

test("the tarball holds what runs, the documentation in both languages, and nothing else", () => {
  const files = npmPack(PLUGIN).files.map(({ path }) => path);
  const documents = ["README", "CHANGELOG"].flatMap((name) => [`${name}.md`, `${name}.zh-CN.md`]);
  const besides = files.filter((path) => !/^(?:src|assets|dist)\//.test(path));
  assert.deepEqual(besides.toSorted(), ["LICENSE", "index.ts", "package.json", ...documents].toSorted());
  // A Pi of an earlier release that still runs starts its tasks with this file of the updated package.
  assert.ok(files.includes("src/runner.mjs"));
  const license = readFileSync(join(PLUGIN, "LICENSE"), "utf8");
  assert.match(license, /Copyright \(c\) 2026 liming/, "the author of the package this one is a fork of");
});

test("Pi loads the package as npm installs it", async (t) => {
  const { errors, extensions } = await discoverAndLoadExtensions(
    [join(packedTool(PLUGIN), "index.ts")],
    tempDir(t),
    tempDir(t),
  );
  assert.deepEqual(errors, []);
  assert.deepEqual([extensions.length, [...extensions[0].commands.keys()], extensions[0].tools.size], [1, ["bg"], 6]);
});
