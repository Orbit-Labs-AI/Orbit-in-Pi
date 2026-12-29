import assert from "node:assert/strict";
import { mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { shortcut } from "../../../Pi/kit/src/settings/setting.ts";
import { checkTool } from "../policy.mjs";
import { cycles } from "../rules/architecture.mjs";
import { brokenLinks, referenceGaps, slug } from "../rules/docs.mjs";
import { HARNESS as SCRIPTS_DIR, readJson, tempDir, writeFiles } from "./support.mjs";

const HARNESS = "node ../../scripts/pi";
const FILES = ["index.ts", "src", "LICENSE", "README.md", "README.zh-CN.md", "CHANGELOG.md", "CHANGELOG.zh-CN.md"];
const MANIFEST = {
  name: "@orbit-labs-ai/pi-sample",
  version: "0.0.1",
  license: "MIT",
  type: "module",
  scripts: {
    test: `${HARNESS}/test.mjs --tool .`,
    typecheck: `${HARNESS}/typecheck.mjs .`,
    "link-host-types": `${HARNESS}/link-host-types.mjs .`,
  },
  files: FILES,
  orbit: { commandAliases: ["sample-alias"] },
};

/** A plugin that follows every rule; each test breaks one. */
function plugin(t) {
  const root = tempDir(t);
  writeFiles(join(root, "Pi", "kit"), { "src/package.ts": "export const definePackage = (_url, names) => names;\n" });
  const tool = writeFiles(join(root, "Pi", "pi-sample"), {
    "package.json": MANIFEST,
    "architecture.json": {
      layers: [
        { name: "app", modules: ["src/extension.ts"] },
        { name: "features", modules: ["src/pane", "src/tasks"] },
        { name: "core", modules: ["src/identity.ts"] },
      ],
    },
    LICENSE: "MIT\n",
    "README.md": "# Pi Sample\n\nEnglish | [简体中文](./README.zh-CN.md)\n\n## Use\n",
    "README.zh-CN.md": "# Pi Sample\n\n[English](./README.md) | 简体中文\n\n## 使用\n",
    "CHANGELOG.md": "# Changelog\n\n## Unreleased\n\n- New.\n\n## 0.0.1 — 2026-12-01\n",
    "CHANGELOG.zh-CN.md": "# 更新日志\n\n## Unreleased\n\n- 新增。\n",
    "index.ts": 'export { default } from "./src/extension.ts";\n',
    "src/extension.ts": [
      'import { IDENTITY } from "./identity.ts";',
      'import { pane } from "./pane/pane.ts";',
      'import { tasks } from "./tasks/tasks.ts";',
      "export default function sample(pi) {",
      "  pi.registerCommand(IDENTITY.command, {});",
      '  pi.registerCommand("sample-alias", {});',
      '  return [pane, tasks, Symbol.for("orbit.pi-sample.state"), process.env.PI_SAMPLE_DEBUG, process.env.PI_CODING_AGENT_DIR];',
      "}",
    ].join("\n"),
    "src/pane/pane.ts": "export const pane = 1;\n",
    "src/tasks/tasks.ts": "export const tasks = 1;\n",
    "src/identity.ts":
      'import { definePackage } from "./kit/package.ts";\nexport const IDENTITY = definePackage(import.meta.url, { product: "Pi Sample", command: "sample", dataDir: "pi-sample" });\n',
    "test/unit/sample.test.mjs":
      'import test from "node:test";\nimport assert from "node:assert/strict";\nimport sample from "../../index.ts";\ntest("the plugin registers a command", () => { const names=[]; sample({registerCommand:name=>names.push(name)}); assert.ok(names.includes("sample")); });\n',
    "test/support/builders.mjs": "export const builder = 1;\n",
  });
  symlinkSync("../../kit/src", join(tool, "src", "kit"));
  return tool;
}

const found = (tool, rule) => checkTool(tool).filter((item) => item.rule.startsWith(rule));
const places = (items) => items.map(({ file, line }) => (line ? `${file}:${line}` : file)).sort();
const said = (items) => items.map(({ message }) => message).join("\n");

test("a plugin that follows the rules breaks none", (t) => {
  const tool = plugin(t);
  writeFiles(tool, { "docs/figures.mjs": "export const figures = [];\n", "docs/screens.mjs": "export default [];\n" });
  assert.deepEqual(checkTool(tool), []);
});

test("the manifest has the names, the three scripts and the shipped files of the repository", (t) => {
  const tool = plugin(t);
  writeFiles(tool, {
    ".claude-plugin/plugin.json": {},
    ".env": "",
    "package.json": {
      ...MANIFEST,
      name: "@orbit/pi-sample",
      license: "ISC",
      scripts: { test: "node --test" },
      files: [...FILES.slice(0, -1), "test", ".claude-plugin", ".env", "missing.md"],
    },
  });
  assert.deepEqual([...new Set(found(tool, "package").map(({ rule }) => rule))].sort(), [
    "package/files",
    "package/license",
    "package/name",
    "package/scripts",
  ]);
  assert.match(said(found(tool, "package/scripts")), /test runs .*test\.mjs[^]*typecheck runs/);
  const files = said(found(tool, "package/files"));
  for (const expected of [
    /must list CHANGELOG\.zh-CN\.md/,
    /must not ship test/,
    /must not ship \.env/,
    /missing\.md, which does not exist/,
  ])
    assert.match(files, expected);
  assert.doesNotMatch(files, /claude-plugin/);
});

test("a package with its own test script still reads the kit it links", (t) => {
  const pi = join(plugin(t), "..");
  const kit = writeFiles(join(pi, "kit"), { "src/prompt.ts": "export const chip = 1, unused = 2;\n" });
  const guest = writeFiles(join(pi, "translator"), {
    "package.json": { scripts: { test: "node --test" } },
    "pi/input.mjs": 'import { chip } from "../src/kit/prompt.ts";\nexport default chip;\n',
  });
  mkdirSync(join(guest, "src"));
  symlinkSync("../../kit/src", join(guest, "src", "kit"));
  const issues = found(kit, "source/dead-export");
  assert.equal(issues.length, 1);
  assert.match(said(issues), /Nothing imports unused/);
});

test("the kit is linked, never copied, and the identity comes from the manifest", (t) => {
  const tool = plugin(t);
  rmSync(join(tool, "src", "kit"));
  mkdirSync(join(tool, "src", "kit"));
  writeFiles(tool, {
    "src/shared/old.ts": "export {};\n",
    "src/identity.ts": 'export const IDENTITY = { version: "0.0.1" };\n',
  });
  assert.deepEqual(places(found(tool, "kit")), ["src/kit", "src/shared"]);
  assert.match(said(found(tool, "identity")), /definePackage/);
  writeFiles(tool, {
    "src/identity.ts":
      'export const IDENTITY = definePackage(import.meta.url, { version: "0.0.1", dataDir: "sample" });\n',
  });
  assert.equal(found(tool, "identity").length, 3);
});

test("a module imports what lies below it, and a neighbour only where architecture.json says so", (t) => {
  const tool = plugin(t);
  writeFiles(tool, {
    "src/pane/pane.ts": 'import { tasks } from "../tasks/tasks.ts";\nexport const pane = tasks;\n',
    "src/tasks/tasks.ts": 'import sample from "../extension.ts";\nexport const tasks = sample;\n',
    "src/loose.ts": "export {};\n",
  });
  assert.match(
    said(found(tool, "architecture")),
    /belongs to no module[^]*src\/tasks \(features\) stands beside it[^]*src\/extension\.ts \(app\) lies above it/,
  );
  assert.equal(found(tool, "architecture/cycle").length, 1);
  const layers = [
    { name: "app", modules: ["src/extension.ts", "src/loose.ts"] },
    { name: "features", modules: ["src/pane", "src/tasks"] },
    { name: "core", modules: ["src/identity.ts", "src/gone"] },
  ];
  writeFiles(tool, {
    "architecture.json": { layers, uses: { "src/pane": ["src/tasks"] } },
    "src/tasks/tasks.ts": "export const tasks = 1;\n",
  });
  assert.equal(said(found(tool, "architecture")), "src/gone does not exist.");
  writeFiles(tool, { "src/pane/pane.ts": "export const pane = 1;\n" });
  assert.match(said(found(tool, "architecture")), /src\/pane no longer imports src\/tasks/);
});

test("a cycle is reported as the way round", () => {
  assert.deepEqual(
    cycles(
      new Map([
        ["a", ["b"]],
        ["b", ["c"]],
        ["c", ["b"]],
      ]),
    ),
    [["b", "c", "b"]],
  );
  assert.deepEqual(
    cycles(
      new Map([
        ["a", ["b", "c"]],
        ["b", ["c"]],
        ["c", []],
      ]),
    ),
    [],
  );
});

test("an export nobody imports is dead, one a test imports is not", (t) => {
  const tool = plugin(t);
  writeFiles(tool, {
    "src/pane/pane.ts": "export const pane = 1;\nexport const unused = 2;\nexport interface Tested {}\n",
    "test/unit/pane.test.ts": 'import type { Tested as Pane } from "../../src/pane/pane.ts";\nconst pane:Pane={};\n',
  });
  assert.deepEqual(
    found(tool, "source/dead-export").map((v) => v.message),
    ["Nothing imports unused: remove it, or stop exporting it."],
  );
});

test("long files and talkative ones are refused", (t) => {
  const tool = plugin(t);
  writeFiles(tool, {
    "src/pane/pane.ts": `export const pane = 1;\n${"pane;\n".repeat(500)}`,
    "src/tasks/tasks.ts": `${"// Says what the next line says.\n".repeat(60)}export const tasks = 1;\n`,
  });
  assert.deepEqual(places(found(tool, "source/size")), ["src/pane/pane.ts"]);
  assert.match(said(found(tool, "source/comments")), /comment lines for 100 lines of code/);
});

test("variables, symbols and commands carry the tool's name", (t) => {
  const tool = plugin(t);
  writeFiles(tool, {
    "src/pane/pane.ts": [
      "export const pane = (pi) => {",
      '  pi.registerCommand("usage", {});',
      '  const own = Symbol.for("outside.sample");',
      '  const LEGACY_OWNER = Symbol.for("outside.pi.rich-markdown.adapter");',
      "  return [own, LEGACY_OWNER, process.env.PI_OTHER_FLAG, process.env.PI_OFFLINE];",
      "};",
    ].join("\n"),
  });
  assert.deepEqual(
    found(tool, "naming")
      .map(({ rule, line }) => `${rule}:${line}`)
      .sort(),
    ["naming/commands:2", "naming/env:5", "naming/symbols:3"],
  );
});

test("handlers that cost the user Pi's prompt cache are refused, also when an entry forwards them", (t) => {
  const tool = plugin(t);
  writeFiles(tool, {
    "src/pane/pane.ts": [
      "// Runs after `turn_end`; a comment may name the event.",
      'export const pane = (pi) => { pi.on("turn_end", () => {});',
      "  pi.on('context', () => {});",
      '  pi.on("context_with_system", () => {}); };',
    ].join("\n"),
    "src/tasks/tasks.ts":
      'export const tasks = pi => { for(const event of ["agent_end", "agent_before_settle"]) pi.on(event,fn); };\n',
  });
  assert.deepEqual(places(found(tool, "prompt-cache")), [
    "src/pane/pane.ts:2",
    "src/pane/pane.ts:3",
    "src/tasks/tasks.ts:1",
  ]);
});

test("tests live in lanes, fail instead of skipping, and are named by what holds", (t) => {
  const tool = plugin(t);
  writeFiles(tool, {
    "engine.ts": "export {};\n",
    "test/loose.test.mjs": "",
    "test/smoke/a.test.mjs": "",
    "test/support/b.test.mjs": "",
    "test/integration/host.test.mjs": [
      'import test from "node:test";',
      'test("B1: snapshot keeps image output", { skip: hostSkip }, () => {});',
      'test("regression #17: parent keys resolve", () => {});',
      'test.todo("later");',
    ].join("\n"),
  });
  assert.deepEqual(places(found(tool, "tests/layout")), [
    "test/loose.test.mjs",
    "test/smoke/a.test.mjs",
    "test/support/b.test.mjs",
  ]);
  assert.deepEqual(
    found(tool, "tests/no-skip").map(({ line }) => line),
    [2, 4],
  );
  assert.deepEqual(
    found(tool, "tests/titles").map(({ line }) => line),
    [2, 3],
  );
  assert.deepEqual(places(found(tool, "layout")), ["engine.ts"]);
});

test("both languages have the same sections, link each other and name what exists", (t) => {
  const tool = plugin(t);
  writeFiles(tool, {
    "README.md":
      "# Pi Sample\n\n[中文](./README.zh-CN.md) [gone](./docs/gone.md) [use](#use) [no](#nowhere)\n\n```md\n[x](./not-a-link.md)\n```\n\n## Use\n",
    "README.zh-CN.md": "# Pi Sample\n\n[English](./README.md)\n\n## 使用\n\n### 多出的一节\n",
    "CHANGELOG.md": "# Changelog\n\n## 0.0.2\n",
  });
  assert.match(said(found(tool, "docs/bilingual")), /different sections/);
  assert.equal(
    said(found(tool, "docs/links")),
    "./docs/gone.md: there is no such file.\n#nowhere: there is no such heading.",
  );
  assert.equal(found(tool, "docs/changelog").length, 2);
  rmSync(join(tool, "README.zh-CN.md"));
  assert.match(said(found(tool, "docs")), /README\.zh-CN\.md is missing/);
});

test("no release stands below a lower version, since Pi would show it as new at every start", (t) => {
  const tool = plugin(t);
  const log = (...headings) => ["# Changelog", "## 0.1.0 — 2026-12-24", ...headings].join("\n\n") + "\n";
  writeFiles(tool, {
    "CHANGELOG.md": log("## 0.1.10 — 2026-12-22", "## 0.1.9 — 2026-12-21"),
    "CHANGELOG.zh-CN.md": log("## 0.0.9 — 2026-12-01", "## 0.0.10 — 2026-12-02"),
  });
  assert.deepEqual(places(found(tool, "docs/changelog")), ["CHANGELOG.md", "CHANGELOG.zh-CN.md"]);
  assert.match(said(found(tool, "docs/changelog")), /0\.1\.10 stands below 0\.1\.0[^]*0\.0\.10 stands below 0\.0\.9/);
  const moved = log("## Before 0.1.0", "### 0.1.10 — 2026-12-22", "### 0.1.9 — 2026-12-21");
  writeFiles(tool, { "CHANGELOG.md": moved, "CHANGELOG.zh-CN.md": moved });
  assert.deepEqual(found(tool, "docs/changelog"), []);
});

test("anchors are those GitHub makes, also for Chinese, code and repeated headings", (t) => {
  assert.deepEqual(["What's new?", "`npm test` and [links](./a.md)", "安装 与 更新"].map(slug), [
    "whats-new",
    "npm-test-and-links",
    "安装-与-更新",
  ]);
  const file = join(
    writeFiles(tempDir(t), { "a.md": "## Same\n## Same\n[one](#same) [two](#same-1) [three](#same-2)\n" }),
    "a.md",
  );
  assert.deepEqual(brokenLinks(file), ["#same-2: there is no such heading."]);
});

test("a README that lost a setting, shows an old default or keeps a removed command is caught", (t) => {
  const setting = (fallback, reload = false) => ({
    fallback,
    text: { reload },
    format: (value) => (value === "" ? "(none)" : String(value)),
  });
  const settings = {
    "pane.side": setting("right"),
    "pane.ratio": setting(42),
    "keys.pane": setting("ctrl+p", true),
    "render.browser": setting(""),
  };
  const table = [
    "| Key | Default |",
    "| --- | --- |",
    "| `pane.side` | left |",
    "| `keys.pane` | ctrl+p |",
    "| `render.browser` | none |",
    "| `pane.gone` | 1 |",
    "",
    "| Command | |",
    "| --- | --- |",
    "| `/sample pane open\\|close` | |",
    "| `/sample old` | |",
  ];
  const file = join(writeFiles(tempDir(t), { "README.md": table.join("\n") }), "README.md");
  assert.deepEqual(referenceGaps(file, { settings, command: "sample", subcommands: ["pane", "help"] }), [
    "setting pane.ratio is not documented.",
    "setting pane.gone is documented, but does not exist.",
    "pane.side: the table does not show its default, right.",
    "/sample help is not documented.",
    "/sample old is documented, but does not exist.",
  ]);
});

test("uses never authorizes an upward import, even dynamically", (t) => {
  const tool = plugin(t);
  const layers = readJson(join(tool, "architecture.json")).layers;
  writeFiles(tool, {
    "architecture.json": { layers, uses: { "src/tasks": ["src/extension.ts"] } },
    "src/tasks/tasks.ts": "export const tasks=()=>import(\x60../extension.ts\x60);",
  });
  assert.match(said(found(tool, "architecture")), /lies above/);
});

test("only an actual import binding from the right module keeps an export alive", (t) => {
  const tool = plugin(t);
  writeFiles(tool, {
    "src/tasks/tasks.ts": "export const tasks=1, unused=2; export interface NeverRead {}",
    "test/support/builders.mjs": '// NeverRead; import {unused} from "../../src/tasks/tasks.ts"\nconst unused=3;',
  });
  const messages = said(found(tool, "source/dead-export"));
  assert.match(messages, /unused/);
  assert.match(messages, /NeverRead/);
});

test("template registrations count and comments or unrelated strings do not", (t) => {
  const tool = plugin(t);
  writeFiles(tool, {
    "src/tasks/tasks.ts":
      "// pi.on('context',fn)\nexport const tasks = pi => pi.on(\x60turn_end\x60, fn);\nconst msg='agent_before_settle';",
  });
  assert.deepEqual(places(found(tool, "prompt-cache")), ["src/tasks/tasks.ts:2"]);
});

test("a tool must exercise behavior, not just name or import a test", (t) => {
  const tool = plugin(t);
  rmSync(join(tool, "test"), { recursive: true });
  assert.match(said(found(tool, "tests")), /behavior/);
  writeFiles(tool, { "test/unit/a.test.mjs": 'import test from "node:test"; test("no",()=>{});' });
  assert.match(said(found(tool, "tests")), /behavior/);
});

test("policy reports computed kit loads before packing", (t) => {
  const tool = plugin(t);
  writeFiles(tool, { "src/extension.ts": "export default name=>import(\x60./kit/\x24{name}.ts\x60);" });
  assert.match(said(checkTool(tool)), /dynamic import/);
});

test("the sources of figures and screenshots are allowed, not arbitrary scripts under docs", (t) => {
  const tool = plugin(t);
  writeFiles(tool, { "docs/figures.mjs": "export {}", "docs/screens.mjs": "export {}", "docs/misc.mjs": "export {}" });
  assert.deepEqual(places(found(tool, "layout")), ["docs/misc.mjs"]);
});

test("only the designated default cell counts, including shortcuts that require reload", (t) => {
  const path = join(tempDir(t), "README.md");
  const settings = {
    "connection.on": { fallback: "on", text: {}, format: String },
    "pane.side": { fallback: "left", text: {}, format: String },
    "keys.open": shortcut({ mac: "ctrl+shift+v", other: "ctrl+alt+v" }, {}),
  };
  const header = "| Key | Values | Default | Effect |\n| --- | --- | --- | --- |";
  const rows = (state, side, keys) =>
    [
      header,
      "| `connection.on` | off | " + state + " | |",
      "| `pane.side` | left \\| right | " + side + " | left |",
      "| `keys.open` | shortcut | " + keys + " | |",
    ].join("\n");
  const gaps = (text) => {
    writeFiles(join(path, ".."), { "README.md": text });
    return referenceGaps(path, { settings });
  };
  assert.equal(gaps(rows("off", "right", "⌃⇧X · Ctrl+Alt+V")).length, 3);
  assert.deepEqual(gaps(rows("`on`", "left", "⌃⇧V · Ctrl+Alt+V").replace("Default", "默认值")), []);
});

test("every repository guide and both language links resolve", () => {
  const docs = ["README.md", "README.zh-CN.md", "CONTRIBUTING.md"];
  assert.deepEqual(
    docs.flatMap((file) => brokenLinks(join(SCRIPTS_DIR, "../..", file))),
    [],
  );
});

test("a shared file that other repositories read by path is an explicit contract", (t) => {
  const tool = plugin(t);
  writeFiles(tool, {
    "package.json": { ...MANIFEST, orbit: { ...MANIFEST.orbit, contracts: ["shared/notification.js"] } },
    "shared/notification.js": "export {}",
    "shared/extra.js": "export {}",
  });
  assert.deepEqual(places(found(tool, "layout")), ["shared/extra.js"]);
});

test("an assertion about the existence of a function alone is not behavior", (t) => {
  const tool = plugin(t);
  writeFiles(tool, {
    "test/unit/sample.test.mjs":
      'import test from "node:test";import assert from "node:assert/strict"; import sample from "../../index.ts";test("exists",()=>assert.equal(typeof sample,"function"));',
  });
  assert.match(said(found(tool, "tests")), /behavior/);
});

test("policy also refuses a reachable module that the manifest leaves out", (t) => {
  const tool = plugin(t);
  writeFiles(tool, {
    "src/tasks/tasks.ts": 'export { tasks } from "../../bin/other.ts";',
    "bin/other.ts": "export const tasks=1;",
  });
  assert.match(said(found(tool, "package/files")), /bin\/other.ts/);
});
