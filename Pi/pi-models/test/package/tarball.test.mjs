import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { walk } from "../../../../scripts/pi/imports.mjs";
import { npmPack } from "../../../../scripts/pi/pack.mjs";
import { readmes, referenceGaps } from "../../../../scripts/pi/rules/docs.mjs";
import { readJson } from "../../../../scripts/pi/testkit/files.mjs";
import { SETTINGS } from "../../src/settings.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const GUIDES = ["README.md", "README.zh-CN.md", "CHANGELOG.md", "CHANGELOG.zh-CN.md", "LICENSE"];

test("the tarball holds the plugin, the core modules it uses and the guides, and needs nothing but Pi", () => {
  const shipped = npmPack(ROOT).files.map(({ path }) => path);
  const own = ["src", "assets"].flatMap((folder) => walk(join(ROOT, folder))).map((path) => relative(ROOT, path));
  const core = shipped.filter((path) => path.startsWith("src/kit/"));
  assert.deepEqual(
    shipped.filter((path) => !core.includes(path)).sort(),
    ["index.ts", "package.json", ...GUIDES, ...own].sort(),
  );
  assert.ok(core.includes("src/kit/settings/store.ts"));
  assert.deepEqual(
    core.filter((path) => /rex|panel/.test(path)),
    [],
    "it opens no panes and has no settings panel",
  );
  const { dependencies, peerDependencies, peerDependenciesMeta } = readJson(join(ROOT, "package.json"));
  assert.equal(dependencies, undefined);
  for (const name of Object.keys(peerDependencies)) assert.ok(peerDependenciesMeta[name].optional, `${name} is Pi's`);
  assert.equal(readFileSync(join(ROOT, "LICENSE"), "utf8"), readFileSync(join(ROOT, "../../LICENSE"), "utf8"));
});

test("both READMEs name every setting there is, and no other", () => {
  for (const readme of readmes(ROOT)) assert.deepEqual(referenceGaps(readme, { settings: SETTINGS }), []);
});
