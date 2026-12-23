import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { discoverHost } from "../host.mjs";
import { buildTsconfig, hostPaths } from "../typecheck.mjs";
import { fakeHost, tempDir, writeFiles } from "./support.mjs";

function setup(t, tsconfig) {
  const { sdkEntry } = fakeHost(tempDir(t));
  const from = discoverHost({ home: tempDir(t), env: { PI_SDK_PATH: sdkEntry } });
  const tool = writeFiles(tempDir(t), { "tsconfig.json": tsconfig });
  return { from, tool };
}

test("host paths map every Pi package, its subpaths and typebox to declarations", (t) => {
  const { from } = setup(t, "{}");
  const paths = hostPaths(from);
  assert.match(paths["@earendil-works/pi-ai"][0], /pi-ai\/dist\/index\.d\.ts$/);
  assert.match(paths["@earendil-works/pi-ai/*"][0], /pi-ai\/dist\/\*\.d\.ts$/);
  assert.match(paths.typebox[0], /typebox\/build\/index\.d\.mts$/);
});

test("the generated config keeps the tool's options and files, and never emits", (t) => {
  const { from, tool } = setup(
    t,
    [
      "{",
      "  // comments and trailing commas are allowed",
      '  "compilerOptions": { "strict": true, "noEmit": false, "paths": { "#own/*": ["./own/*"] }, },',
      '  "include": ["index.ts", "src/**/*.ts"],',
      "}",
    ].join("\n"),
  );
  const config = buildTsconfig(tool, from);
  assert.equal(config.compilerOptions.strict, true);
  assert.equal(config.compilerOptions.noEmit, true);
  assert.deepEqual(config.compilerOptions.types, ["node"]);
  assert.deepEqual(config.compilerOptions.paths["#own/*"], ["./own/*"]);
  assert.ok(config.compilerOptions.paths["@earendil-works/pi-coding-agent"]);
  assert.deepEqual(config.include, [join(tool, "index.ts"), join(tool, "src/**/*.ts")]);
});

test("a tsconfig without include checks index.ts and src/", (t) => {
  const { from, tool } = setup(t, '{ "compilerOptions": {} }');
  assert.deepEqual(buildTsconfig(tool, from).include, [join(tool, "index.ts"), join(tool, "src/**/*.ts")]);
});
