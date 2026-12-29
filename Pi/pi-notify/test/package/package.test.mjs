import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import test from "node:test";
import { discoverAndLoadExtensions } from "@earendil-works/pi-coding-agent";
import { npmPack } from "../../../../scripts/pi/pack.mjs";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { packedTool } from "../../../../scripts/pi/testkit/packed.mjs";
import { PLUGIN } from "../support/notify.mjs";

test("the tarball holds the plugin, the command line program and the module for desktop apps", () => {
  const files = npmPack(PLUGIN).files.map(({ path }) => path);
  const documents = ["README", "CHANGELOG"].flatMap((name) => [`${name}.md`, `${name}.zh-CN.md`]);
  const programs = ["index.ts", "pi_notify.py", "shared/notification.js", "shared/package.json"];
  const besides = files.filter((path) => !/^(?:assets|dist)\//.test(path));
  assert.deepEqual(besides.toSorted(), ["LICENSE", "package.json", ...documents, ...programs].toSorted());
});

test("Pi loads the package as npm installs it, and its other two parts work from there", async (t) => {
  const folder = packedTool(PLUGIN);
  const { errors, extensions } = await discoverAndLoadExtensions([join(folder, "index.ts")], tempDir(t), tempDir(t));
  assert.deepEqual([errors, [...extensions[0].commands.keys()]], [[], ["notify"]]);
  const program = join(folder, "pi_notify.py");
  assert.ok(statSync(program).mode & 0o100, "the program can be linked into the PATH and run");
  assert.match(execFileSync("python3", ["-B", program, "x", "--dry-run"], { encoding: "utf8" }), /banner\(/);
  const { createNotifier } = createRequire(import.meta.url)(join(folder, "shared", "notification.js"));
  assert.equal(createNotifier().notify({ title: "x" }).status, "unsupported");
});
