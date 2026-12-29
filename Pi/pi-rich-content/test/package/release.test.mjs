import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { hostPackageDir } from "../../../../scripts/pi/host.mjs";
import { readJson } from "../../../../scripts/pi/testkit/files.mjs";
import { IDENTITY } from "../../src/identity.ts";
import { toolDir } from "../support/pi.mjs";

test("the runtime and the locked dependencies describe the package npm installs", () => {
  const manifest = readJson(join(toolDir, "package.json"));
  const lock = readJson(join(toolDir, "package-lock.json"));
  assert.equal(lock.name, manifest.name);
  assert.equal(lock.version, manifest.version);
  assert.equal(IDENTITY.packageName, manifest.name);
  assert.equal(IDENTITY.version, manifest.version);
  for (const section of [
    "name",
    "version",
    "license",
    "engines",
    "dependencies",
    "peerDependencies",
    "peerDependenciesMeta",
    "devDependencies",
  ])
    assert.deepEqual(lock.packages[""][section], manifest[section], section);
  for (const peer of ["@earendil-works/pi-coding-agent", "@earendil-works/pi-tui", "typebox"]) {
    assert.equal(manifest.peerDependencies[peer], "*");
    assert.equal(manifest.peerDependenciesMeta[peer].optional, true, `npm must not install a second ${peer}`);
    assert.ok(!lock.packages["node_modules/" + peer], "the package must not bring a second Pi host");
  }
});

test("the viewer bundles the same terminal library as the Pi under test", () => {
  const name = "@earendil-works/pi-tui";
  const { version } = readJson(join(hostPackageDir(name), "package.json"));
  const { dependencies } = readJson(join(toolDir, "package.json"));
  assert.equal(
    dependencies["viewer-tui"],
    `npm:${name}@${version}`,
    "Review the viewer imports and renew its license when updating Pi.",
  );
});

test("both changelogs identify the early versions as pre-releases", () => {
  for (const [file, label] of [
    ["CHANGELOG.md", "pre-release"],
    ["CHANGELOG.zh-CN.md", "预发布版"],
  ]) {
    const notes = readFileSync(join(toolDir, file), "utf8");
    for (const version of ["0.0.1", "0.0.2", "0.0.3"]) assert.ok(notes.includes("## " + version + " — " + label));
  }
});
