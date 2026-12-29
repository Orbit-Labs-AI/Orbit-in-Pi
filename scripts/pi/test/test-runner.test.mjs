import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { affected, changedFiles, laneFiles } from "../test-selection.mjs";
import { parseLanes, parseOptions, select } from "../test.mjs";
import { setEnv } from "../testkit/files.mjs";
import { commitAll, git, initRepo, tempDir, writeFiles } from "./support.mjs";

const RUNNER = fileURLToPath(new URL("../test.mjs", import.meta.url));
const passing = (name, body = "") => `import test from "node:test";\n${body}\ntest("${name}", () => {});\n`;

/** Its viewer test reaches src/b.ts through src/a.ts; its settings test names src/c.ts by path. */
function sampleTool(root) {
  const tool = writeFiles(join(root, "Pi", "pi-sample"), {
    "package.json": { name: "@orbit-labs-ai/pi-sample", version: "0.0.1", type: "module" },
    "README.md": "# Sample\n",
    "src/a.ts": 'import { b } from "./b.ts";\nexport const a = () => b + 1;\n',
    "src/b.ts": "export const b = 1;\n",
    "src/c.ts": "export const c = 3;\n",
    "test/unit/viewer.test.mjs": passing(
      "the viewer opens",
      'import { a } from "../../src/a.ts";\nif (a() !== 2) throw new Error("wrong");',
    ),
    "test/unit/nested/isolation.test.mjs": [
      'import assert from "node:assert/strict";',
      'import { getCompileCacheDir } from "node:module";',
      'import test from "node:test";',
      'test("runs offline in an agent folder of its own", () => {',
      '  assert.equal(process.env.PI_OFFLINE, "1");',
      "  assert.equal(getCompileCacheDir(), undefined);",
      "  assert.match(process.env.PI_CODING_AGENT_DIR, /pi-test-agent-/);",
      "});",
    ].join("\n"),
    "test/integration/settings.test.mjs": passing("settings are kept", 'const source = "src/c.ts";'),
    "test/e2e/viewer.test.mjs": passing("the viewer opens in Pi"),
    "test/package/meta.test.mjs": passing("metadata"),
    "test/support/helper.mjs": "export const helper = 1;\n",
  });
  return realpathSync(tool);
}

const short = (tool, selected) =>
  Object.values(selected)
    .flat()
    .map((file) => file.slice(tool.length + "/test/".length));
const run = (tool, ...args) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [RUNNER, "--tool", tool, ...args], {
    encoding: "utf8",
    env: { ...process.env, NODE_OPTIONS: "" },
  });
  return { status, output: stdout + stderr };
};

test("without anything to narrow it a run is the fast lanes; an area, a change or a failure is looked for in all", () => {
  assert.deepEqual(parseOptions([]).lanes, ["unit", "integration"]);
  assert.deepEqual(parseOptions(["viewer"]).lanes, ["unit", "integration", "e2e", "package"]);
  assert.deepEqual(parseOptions(["--changed", "--lane", "unit"]).lanes, ["unit"]);
  assert.deepEqual([parseLanes("all").length, parseLanes("integration,unit")], [4, ["unit", "integration"]]);
  assert.throws(() => parseLanes("smoke"), /Unknown lane smoke/);
  assert.throws(() => parseOptions(["--concurrency", "0"]), /positive whole number/);
});

test("areas are combined, and narrowed by a lane", (t) => {
  const tool = sampleTool(tempDir(t));
  const pick = (...args) => short(tool, select(tool, parseOptions(args)));
  assert.deepEqual(pick("viewer"), ["unit/viewer.test.mjs", "e2e/viewer.test.mjs"]);
  assert.deepEqual(pick("viewer", "settings", "--lane", "unit,integration"), [
    "unit/viewer.test.mjs",
    "integration/settings.test.mjs",
  ]);
  assert.deepEqual(pick("nothing"), []);
});

test("a change selects the tests that reach it, through imports and through files they name", (t) => {
  const tool = sampleTool(tempDir(t));
  const pick = (...changed) =>
    ["unit", "integration", "package"].flatMap((lane) =>
      affected(
        tool,
        lane,
        laneFiles(tool, lane),
        changed.map((file) => join(tool, file)),
      ).map((file) => file.slice(tool.length + 6)),
    );
  assert.deepEqual(pick("src/b.ts"), ["unit/viewer.test.mjs"]);
  assert.deepEqual(pick("src/c.ts"), ["integration/settings.test.mjs"]);
  assert.deepEqual(pick("README.md"), ["package/meta.test.mjs"]);
  assert.deepEqual(pick("test/unit/nested/isolation.test.mjs"), ["unit/nested/isolation.test.mjs"]);
  assert.equal(affected(tool, "unit", laneFiles(tool, "unit"), [RUNNER]).length, 2, "the harness reaches all");
});

test("what counts as changed is committed, unstaged and untracked work since the base", (t) => {
  const root = tempDir(t);
  const tool = sampleTool(root);
  initRepo(root);
  const base = commitAll(root);
  writeFiles(tool, { "src/b.ts": "export const b = 2;\n", "src/new.ts": "export {};\n" });
  git(root, "add", "Pi/pi-sample/src/b.ts");
  assert.deepEqual(
    changedFiles(tool, base)
      .files.map((file) => file.slice(tool.length + 1))
      .sort(),
    ["src/b.ts", "src/new.ts"],
  );
});

test("each lane runs isolated and is reported with its time", (t) => {
  setEnv(t, { NODE_COMPILE_CACHE: tempDir(t), NODE_DISABLE_COMPILE_CACHE: undefined });
  const { status, output } = run(sampleTool(tempDir(t)), "--lane", "unit,package");
  assert.equal(status, 0, output);
  assert.match(output, /^unit\s+2\s+pass\s+\d+\.\d+s$/m);
  assert.match(output, /^total\s+3\s+pass/m);
});

test("a failure fails the run, and --failed runs that file alone until it passes", (t) => {
  const tool = sampleTool(tempDir(t));
  writeFiles(tool, {
    "test/unit/broken.test.mjs": 'import test from "node:test";\ntest("broken", () => { throw new Error("no"); });\n',
  });
  assert.match(run(tool, "--lane", "unit").output, /^unit\s+3\s+FAIL/m);
  assert.equal(run(tool, "--failed", "--list").output.trim(), "unit\ttest/unit/broken.test.mjs");
  writeFiles(tool, { "test/unit/broken.test.mjs": passing("mended") });
  assert.match(run(tool, "--failed").output, /^total\s+1\s+pass/m);
  assert.equal(run(tool, "--failed", "--list").output.trim(), "");
});

test("--grep narrows by the name of the test, and a tool folder without a package is refused", (t) => {
  const tool = sampleTool(tempDir(t));
  assert.match(run(tool, "--grep", "settings are kept").output, /ℹ pass 1/);
  const { status, output } = run(tempDir(t));
  assert.deepEqual([status, /is not a tool folder/.test(output)], [2, true]);
});

test("a deleted module selects a test reaching it through a template import", (t) => {
  const tool = sampleTool(tempDir(t));
  writeFiles(tool, { "src/a.ts": "export const a=()=>import(\x60./b.ts\x60)" });
  const removed = join(tool, "src", "b.ts");
  rmSync(removed);
  assert.deepEqual(affected(tool, "unit", laneFiles(tool, "unit"), [removed]), [
    join(tool, "test/unit/viewer.test.mjs"),
  ]);
});

test("a failed test registered by a helper is retried from its lane entry", (t) => {
  const tool = sampleTool(tempDir(t));
  writeFiles(tool, {
    "test/unit/imported.test.mjs": 'import "../support/helper.mjs";',
    "test/support/helper.mjs": 'import test from "node:test"; test("failure",()=>{throw Error("no")});',
  });
  assert.equal(run(tool, "--lane", "unit").status, 1);
  assert.equal(run(tool, "--failed", "--list").output.trim(), "unit\ttest/unit/imported.test.mjs");
});

test("a release cannot pass with no tests, an empty changed selection is explicit", (t) => {
  const tool = writeFiles(tempDir(t), { "package.json": { name: "empty" } });
  assert.notEqual(run(tool, "--lane", "all").status, 0);
  initRepo(tool);
  commitAll(tool);
  const changed = run(tool, "--changed");
  assert.equal(changed.status, 0, changed.output);
  assert.match(changed.output, /no tests selected/i);
  assert.doesNotMatch(changed.output, /\bpass\b/);
});

test("a file with no tests cannot count as a successful release lane", (t) => {
  const tool = writeFiles(tempDir(t), {
    "package.json": { name: "empty" },
    "test/unit/empty.test.mjs": "// not a test",
  });
  assert.notEqual(run(tool, "--lane", "all").status, 0);
});
