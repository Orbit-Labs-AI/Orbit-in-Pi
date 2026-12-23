import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { CONFIG_URL } from "../shared/core.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
test("agent hook implementations have symmetric directories and the Pi manifest has one entry", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  assert.deepEqual(pkg.pi.extensions, ["./pi/index.ts"]);
  for (const file of [
    "pi/index.ts",
    "pi/input.mjs",
    "pi/answers.mjs",
    "pi/output.mjs",
    "pi/controls.mjs",
    "pi/widget.mjs",
    "pi/trace.mjs",
    "pi/history.mjs",
    "pi/backend.mjs",
    "pi/model.mjs",
    "claude-code/hooks/register.js",
    "claude-code/bridge.mjs",
  ])
    assert.ok(existsSync(join(root, file)), file);
  for (const file of ["pi.ts", "pi-input.mjs", "pi-output.mjs", "pi-controls.mjs", "trace.mjs", "bridge.mjs"])
    assert.equal(existsSync(join(root, file)), false, file);
  assert.equal(
    fileURLToPath(CONFIG_URL),
    join(root, "config.json"),
    "Moving shared code must not move personal configuration",
  );
  assert.ok(statSync(join(root, "install.sh")).mode & 0o111);
});

test("Claude's in-plugin scanner is an exact generated copy of the shared rules", () => {
  const source = readFileSync(join(root, "shared/literals.mjs"), "utf8");
  const generated = readFileSync(join(root, "claude-code/hooks/literals.js"), "utf8");
  assert.equal(
    generated,
    "// Generated from shared/literals.mjs; run npm run sync:shared. Do not edit.\n" + source,
    "Run npm run sync:shared after changing the shared scanner",
  );
});

test("local source imports resolve after relocation and shared code has no adapter imports", () => {
  const walk = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() && !e.name.startsWith(".")
        ? walk(join(dir, e.name))
        : e.isFile() && /\.(mjs|js|ts)$/.test(e.name)
          ? [join(dir, e.name)]
          : [],
    );
  for (const path of [
    join(root, "cli.mjs"),
    join(root, "control.mjs"),
    join(root, "import-history.mjs"),
    ...["shared", "pi", "claude-code", "scripts"].flatMap((dir) => walk(join(root, dir))),
  ]) {
    const text = readFileSync(path, "utf8");
    for (const match of text.matchAll(/(?:from\s+|require\(\s*)["'](\.[^"']+)["']/g))
      assert.ok(existsSync(join(dirname(path), match[1])), `${path}: ${match[1]}`);
    if (path.startsWith(join(root, "shared") + "/"))
      assert.doesNotMatch(text, /(?:from\s+|require\(\s*)["'].*(?:\/pi\/|\/claude-code\/|pi-coding-agent|pi-tui)/);
  }
});
