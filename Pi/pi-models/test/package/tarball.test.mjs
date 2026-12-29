import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ModuleGraph, walk } from "../../../../scripts/pi/imports.mjs";
import { readmes, referenceGaps } from "../../../../scripts/pi/rules/docs.mjs";
import { packageName, runtime } from "../../../../scripts/pi/runtime.mjs";
import { readJson } from "../../../../scripts/pi/testkit/files.mjs";
import { packedPackage } from "../../../../scripts/pi/testkit/packed.mjs";
import { SETTINGS } from "../../src/settings.ts";

const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const GUIDES = ["README.md", "README.zh-CN.md", "CHANGELOG.md", "CHANGELOG.zh-CN.md", "LICENSE"];

test("the tarball holds the plugin, the core modules it uses and the guides, and needs nothing but Pi", () => {
  const { root, entry } = packedPackage(ROOT);
  const shipped = entry.files.map(({ path }) => path);
  const own = walk(join(ROOT, "assets")).map((path) => relative(ROOT, path).split(sep).join("/"));
  const core = [...runtime(ROOT, readJson(join(ROOT, "package.json"))).values()]
    .map((path) => path.split(sep).join("/"))
    .filter((path) => path.startsWith("src/kit/"));
  assert.deepEqual(
    shipped.filter((path) => !/^dist\/[^/]+\.cjs$/.test(path)).sort(),
    ["index.ts", "package.json", ...GUIDES, ...own].sort(),
  );
  assert.ok(core.includes("src/kit/settings/store.ts"));
  assert.deepEqual(
    core.filter((path) => /\/rex\/|settings\/panel/.test(path)),
    [],
    "it opens no panes and has no settings panel",
  );
  const { dependencies, peerDependencies, peerDependenciesMeta } = readJson(join(root, "package.json"));
  assert.equal(dependencies, undefined);
  const graph = new ModuleGraph(root);
  const imports = graph.read(join(root, "index.ts")).edges.map(({ specifier }) => packageName(specifier));
  for (const name of new Set(imports.filter((name) => name.startsWith("@earendil-works/")))) {
    assert.equal(peerDependencies[name], "*", `${name} comes from Pi`);
    assert.equal(peerDependenciesMeta[name].optional, true);
  }
  assert.equal(readFileSync(join(ROOT, "LICENSE"), "utf8"), readFileSync(join(ROOT, "../../LICENSE"), "utf8"));
});

test("both READMEs name every setting there is, and no other", () => {
  for (const readme of readmes(ROOT)) assert.deepEqual(referenceGaps(readme, { settings: SETTINGS }), []);
});
