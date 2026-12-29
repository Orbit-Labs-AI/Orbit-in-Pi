import assert from "node:assert/strict";
import { mkdirSync, readFileSync, renameSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { walk } from "../imports.mjs";
import { npmPack, packEntry, stage, withPublicLinks, withPublicPictures } from "../pack.mjs";
import { checkTool } from "../policy.mjs";
import { packedTool } from "../testkit/packed.mjs";
import { readJson, tempDir, writeFiles } from "./support.mjs";

const NAME = "@orbit-labs-ai/pi-sample";

/** A plugin that uses one module of the kit, which needs a second one, and ships a file of a development dependency. */
function plugin(t) {
  const root = tempDir(t);
  writeFiles(join(root, "Pi", "kit"), {
    "src/used.ts": 'export { deep } from "./deep/deep.ts";\n',
    "src/deep/deep.ts": "export const deep = 1;\n",
    "src/unused.ts": "export {};\n",
  });
  const tool = writeFiles(join(root, "Pi", "pi-sample"), {
    "package.json": {
      name: NAME,
      private: true,
      version: "0.0.1",
      type: "module",
      files: ["index.ts", "src", "README.md", "assets"],
      scripts: { test: "x" },
      devDependencies: { viewer: "1.0.0" },
      orbit: { vendor: { viewer: ["dist/*.min.js", "LICENSE"] } },
    },
    "index.ts": 'export { deep } from "./src/main.ts";\n',
    "src/main.ts": 'export { deep } from "./kit/used.ts";\n',
    "README.md": '# Sample\n\n![Picture](./assets/a.svg) [Guide](./docs/guide.md)\n\n<img src="./assets/b.svg">\n',
    "assets/a.svg": "<svg/>",
    "assets/b.svg": "<svg/>",
    "notes.md": "not shipped\n",
    "node_modules/viewer/package.json": { name: "viewer" },
    "node_modules/viewer/dist/viewer.min.js": "viewer\n",
    "node_modules/viewer/dist/viewer.js": "large\n",
    "node_modules/viewer/LICENSE": "MIT\n",
  });
  symlinkSync("../../kit/src", join(tool, "src", "kit"));
  return tool;
}

test("a package ships its files, the kit modules it reaches and the vendored files, but no development metadata", (t) => {
  const tool = plugin(t);
  const files = npmPack(tool)
    .files.map(({ path }) => path)
    .sort();
  assert.deepEqual(files, [
    "README.md",
    "assets/a.svg",
    "assets/b.svg",
    "index.ts",
    "package.json",
    "src/kit/deep/deep.ts",
    "src/kit/used.ts",
    "src/main.ts",
    "vendor/viewer/LICENSE",
    "vendor/viewer/dist/viewer.min.js",
  ]);
  const target = tempDir(t);
  stage(tool, target);
  const { scripts, devDependencies, orbit, ...manifest } = readJson(join(target, "package.json"));
  assert.equal(manifest.private, undefined);
  assert.deepEqual(
    [scripts, devDependencies, orbit, manifest.name, manifest.files.at(-1)],
    [undefined, undefined, undefined, NAME, "vendor"],
  );
});

const BUNDLE = "@orbit-labs-ai/orbit-in-pi";

const listed = (name, extensions) => ({
  keywords: ["pi-package"],
  pi: { extensions, image: `https://cdn.jsdelivr.net/npm/${name}/assets/a.svg` },
});

function repository(t) {
  const tool = plugin(t);
  const root = join(tool, "../..");
  const manifest = {
    name: BUNDLE,
    private: true,
    version: "0.1.0",
    files: ["README.md", "assets"],
    ...listed(BUNDLE, ["./Pi/pi-sample/index.ts", "./Pi/translator/pi/entry.ts"]),
    dependencies: { reader: "1.2.0" },
    scripts: { test: "dev" },
    devDependencies: { testing: "1" },
  };
  writeFiles(root, {
    "package.json": manifest,
    "README.md": "![Picture](./assets/a.svg)",
    "assets/a.svg": "<svg/>",
    "scripts/internal.mjs": "",
    "Pi/pi-sample/package.json": { ...readJson(join(tool, "package.json")), ...listed(NAME, ["./index.ts"]) },
    "Pi/pi-sample/index.ts": 'import "./src/main.ts"; export default function sample() {}',
    "Pi/translator/package.json": {
      name: "@orbit-labs-ai/translator",
      private: true,
      version: "0.1.0",
      files: ["pi", "assets"],
      ...listed("@orbit-labs-ai/translator", ["./pi/entry.ts"]),
      dependencies: manifest.dependencies,
    },
    "Pi/translator/assets/a.svg": "<svg/>",
    "Pi/translator/pi/entry.ts": "export default function translator() {}",
  });
  return { root, manifest };
}

test("the bundle contains the standalone packages, including their manifests, and only the root's public files", (t) => {
  const { root } = repository(t);
  const files = npmPack(root).files.map(({ path }) => path);
  const target = tempDir(t);
  stage(root, target);
  const manifest = readJson(join(target, "package.json"));
  for (const key of ["private", "scripts", "devDependencies"]) assert.equal(manifest[key], undefined);
  const expected = ["package.json", "README.md", "assets/a.svg"];
  for (const dir of ["Pi/pi-sample", "Pi/translator"]) {
    const single = stage(join(root, dir), tempDir(t));
    assert.deepEqual(readJson(join(target, dir, "package.json")), readJson(join(single, "package.json")));
    expected.push(...npmPack(join(root, dir)).files.map(({ path }) => dir + "/" + path));
  }
  assert.deepEqual(files.sort(), expected.sort());
  assert.match(readFileSync(join(target, "README.md"), "utf8"), /orbit-in-pi@0\.1\.0\/assets\/a\.svg/);
});

function engine(tool, main, field = "dependencies") {
  const pkg = readJson(join(tool, "package.json"));
  pkg[field] = { shapes: "1.0.0" };
  pkg.orbit.bundle = { shapes: ["LICENSE", "fonts", "skin.css", "package.json"] };
  writeFiles(tool, {
    "package.json": pkg,
    "src/main.ts": main,
    "node_modules/shapes/package.json": {
      name: "shapes",
      version: "1.0.0",
      exports: {
        ".": { import: "./entry.js", require: "./common.cjs" },
        "./dist/index": "./dist/index.js",
        "./style": "./skin.css",
        "./package.json": "./package.json",
      },
    },
    "node_modules/shapes/common.cjs": 'module.exports = "wrong entry";',
    "node_modules/shapes/entry.js": 'export const what = "root";',
    "node_modules/shapes/dist/index.js": 'export const what = "subpath";',
    "node_modules/shapes/fonts/a.ttf": "glyphs",
    "node_modules/shapes/skin.css": "main { color: red }",
    "node_modules/shapes/LICENSE": "MIT",
  });
  return pkg;
}

test("bundling preserves separate root and subpath exports even when one is named dist/index", async (t) => {
  const tool = plugin(t);
  engine(tool, 'export {what} from "shapes"; export const sub = (await import("shapes/dist/index")).what;');
  const target = stage(tool, tempDir(t));
  const { what, sub } = await import(pathToFileURL(join(target, "src/main.ts")));
  assert.deepEqual([what, sub], ["root", "subpath"]);
});

test("a bundled entry still resolves beside its fonts, even without a dist directory", async (t) => {
  const tool = plugin(t);
  engine(tool, 'export const font = new URL("fonts/a.ttf", import.meta.resolve("shapes"));');
  const target = stage(tool, tempDir(t));
  const { font } = await import(pathToFileURL(join(target, "src/main.ts")));
  assert.equal(readFileSync(font, "utf8"), "glyphs");
});

test("resolved assets use the package export map and retain their original bytes", async (t) => {
  const tool = plugin(t);
  engine(
    tool,
    'export const css = import.meta.resolve("shapes/style"); export const pkg = import.meta.resolve("shapes/package.json");',
  );
  const target = stage(tool, tempDir(t));
  const { css, pkg } = await import(pathToFileURL(join(target, "src/main.ts")));
  assert.equal(readFileSync(new URL(css), "utf8"), "main { color: red }");
  assert.equal(readJson(new URL(pkg)).name, "shapes");
});

test("resolving an asset missing from orbit.bundle fails before publishing a broken URL", (t) => {
  const tool = plugin(t);
  const pkg = engine(tool, 'export const css = import.meta.resolve("shapes/style");');
  pkg.orbit.bundle.shapes = ["LICENSE"];
  writeFiles(tool, { "package.json": pkg });
  assert.throws(() => stage(tool, tempDir(t)), /shapes\/style.*orbit\.bundle/);
});

test("new.target.resolve does not introduce a package dependency", (t) => {
  const tool = plugin(t);
  writeFiles(tool, { "src/main.ts": 'function create(){return new.target.resolve("not-an-import")}' });
  assert.doesNotThrow(() => stage(tool, tempDir(t)));
});

test("two different modules cannot silently write to the same output", (t) => {
  const tool = plugin(t);
  engine(tool, 'import "shapes"; import "shapes/other";');
  const folder = join(tool, "node_modules/shapes");
  const pkg = readJson(join(folder, "package.json"));
  pkg.exports["./other"] = "./entry.mjs";
  writeFiles(folder, { "package.json": pkg, "entry.mjs": 'export const what = "other";' });
  assert.throws(() => stage(tool, tempDir(t)), /shapes.*entry\.mjs/);
});

test("an engine cannot silently replace the assets of a vendor of the same name", (t) => {
  const tool = plugin(t);
  const pkg = engine(tool, 'import "shapes";');
  pkg.orbit.vendor.shapes = ["fonts"];
  writeFiles(tool, { "package.json": pkg });
  assert.throws(() => stage(tool, tempDir(t)), /shapes.*vendor.*bundle/);
});

for (const field of ["optionalDependencies", "peerDependencies"]) {
  test("a bundled engine no longer needs a separate install from " + field, (t) => {
    const tool = plugin(t);
    const pkg = engine(tool, 'import "shapes";', field);
    if (field === "peerDependencies") pkg.peerDependenciesMeta = { shapes: { optional: true } };
    writeFiles(tool, { "package.json": pkg });
    const result = readJson(join(stage(tool, tempDir(t)), "package.json"));
    assert.equal(result[field]?.shapes, undefined);
    assert.equal(result.peerDependenciesMeta?.shapes, undefined);
  });
}

test("a bundled package must ship its license or third-party notices", (t) => {
  const tool = plugin(t);
  const pkg = engine(tool, 'import "shapes";');
  pkg.orbit.bundle.shapes = ["fonts"];
  writeFiles(tool, { "package.json": pkg });
  assert.throws(() => stage(tool, tempDir(t)), /Missing license.*shapes/);
});

test("an engine can include a listed dependency only from the exact installation whose license ships", async (t) => {
  const tool = plugin(t);
  const pkg = engine(tool, 'export { value } from "shapes";');
  pkg.orbit.bundle.ink = ["LICENSE"];
  writeFiles(tool, {
    "package.json": pkg,
    "node_modules/shapes/entry.js": 'export { value } from "ink";',
    "node_modules/ink/package.json": { name: "ink", main: "index.js" },
    "node_modules/ink/index.js": "export const value = 1;",
    "node_modules/ink/LICENSE": "Ink terms",
  });
  const target = stage(tool, tempDir(t));
  assert.equal((await import(pathToFileURL(join(target, "src/main.ts")))).value, 1);
  assert.equal(readFileSync(join(target, "vendor/ink/LICENSE"), "utf8"), "Ink terms");
  writeFiles(tool, {
    "node_modules/shapes/node_modules/ink/package.json": { name: "ink", main: "index.js" },
    "node_modules/shapes/node_modules/ink/index.js": "export const value = 2;",
  });
  assert.throws(() => stage(tool, tempDir(t)), /Unlisted bundled dependency: .*ink/);
});

test("a nested third-party input cannot be shipped without reviewing its license", (t) => {
  const tool = plugin(t);
  engine(tool, 'import "shapes";');
  writeFiles(join(tool, "node_modules/shapes"), {
    "entry.js": 'export { value } from "ink";',
    "node_modules/ink/package.json": { name: "ink", main: "index.js" },
    "node_modules/ink/index.js": "export const value = 1;",
  });
  assert.throws(() => stage(tool, tempDir(t)), /Unlisted bundled dependency: .*ink/);
});

test("npm must include generated chunks and copied files even when the manifest names a directory", (t) => {
  const tool = plugin(t);
  engine(tool, 'import "shapes"; import "shapes/dist/index";');
  writeFiles(join(tool, "node_modules/shapes"), {
    "entry.js": 'export { value } from "./shared.js";',
    "dist/index.js": 'export { value } from "../shared.js";',
    "shared.js": "export const value = {};",
  });
  const required = new Set();
  stage(tool, tempDir(t), required);
  const files = npmPack(tool)
    .files.map(({ path }) => path)
    .filter((path) => path.startsWith("vendor/"));
  assert.ok(files.some((path) => path.includes("/chunk-")));
  for (const file of files) assert.ok(required.has(file), file);
});

test("a package has the same files wherever its dependencies lie, as the release links them from the checkout", (t) => {
  const tool = plugin(t);
  engine(tool, 'import "shapes"; import "shapes/dist/index";');
  writeFiles(join(tool, "node_modules/shapes"), {
    "entry.js": 'export { value } from "./shared.js";',
    "dist/index.js": 'export { value } from "../shared.js";',
    "shared.js": "export const value = {};",
  });
  const files = () => {
    const target = stage(tool, tempDir(t));
    return walk(target).map((file) => relative(target, file));
  };
  const beside = files();
  const elsewhere = join(tempDir(t), "modules");
  renameSync(join(tool, "node_modules"), elsewhere);
  symlinkSync(elsewhere, join(tool, "node_modules"));
  assert.deepEqual(files(), beside);
});

test("the aggregate installation keeps runtime dependencies but drops the engines already built into a plugin", (t) => {
  const { root, manifest } = repository(t);
  engine(join(root, "Pi/pi-sample"), 'import "shapes";');
  manifest.dependencies.shapes = "1.0.0";
  writeFiles(root, { "package.json": manifest });
  const target = stage(root, tempDir(t));
  assert.deepEqual(readJson(join(target, "package.json")).dependencies, { reader: "1.2.0" });
  assert.equal(readJson(join(target, "Pi/pi-sample/package.json")).dependencies.shapes, undefined);
});

test("the bundle rule catches missing plugins, other versions, publishable sources and what pi.dev cannot list", (t) => {
  const { root, manifest } = repository(t);
  assert.deepEqual(checkTool(root), []);
  writeFiles(root, {
    "package.json": {
      ...manifest,
      pi: { extensions: ["./Pi/pi-sample/index.ts"] },
      dependencies: { reader: "2", viewer: "1" },
    },
    "Pi/pi-sample/package.json": {
      ...readJson(join(root, "Pi/pi-sample/package.json")),
      keywords: [],
      private: false,
    },
  });
  const violations = checkTool(root)
    .map(({ message }) => message)
    .join("\n");
  for (const part of [
    /Pi\/translator\/pi\/entry\.ts/,
    /reader.*1\.2\.0/,
    /viewer/,
    /private/,
    /keyword pi-package/,
    /pi\.image must be .*orbit-in-pi/,
  ])
    assert.match(violations, part);
  assert.throws(() => npmPack(root), /Pi\/translator/);
  writeFiles(root, { "package.json": { ...manifest, files: [...manifest.files, "scripts"] } });
  assert.throws(() => npmPack(root), /Do not copy scripts/);
});

test("a README on npm shows its pictures from the published package", () => {
  const shown = withPublicPictures('![A](./assets/a.svg) <source srcset="./assets/b.svg"> [Guide](./docs/guide.md)', {
    name: NAME,
    version: "0.0.1",
  });
  const base = `https://cdn.jsdelivr.net/npm/${NAME}@0.0.1/assets`;
  assert.equal(shown, `![A](${base}/a.svg) <source srcset="${base}/b.svg"> [Guide](./docs/guide.md)`);
});

test("a document that only the repository has is linked on GitHub; the package's own files and other addresses stay", () => {
  const repository = { url: "git+https://github.com/Orbit-Labs-AI/Orbit-in-Pi.git", directory: "Pi/pi-sample" };
  const carried = (path) => path === "./CHANGELOG.md";
  const text = "[a](./CHANGELOG.md) [b](../pi-other/README.md#use) [c](./docs/x.md) [d](#here) [e](https://pi.dev)";
  const base = "https://github.com/Orbit-Labs-AI/Orbit-in-Pi/blob/main/Pi";
  assert.equal(
    withPublicLinks(text, { repository }, carried),
    `[a](./CHANGELOG.md) [b](${base}/pi-other/README.md#use) [c](${base}/pi-sample/docs/x.md) [d](#here) [e](https://pi.dev)`,
  );
});

test("a README picture that the package leaves out stops the packing: npm would show a broken one", (t) => {
  const tool = plugin(t);
  const manifest = readJson(join(tool, "package.json"));
  writeFiles(tool, { "package.json": { ...manifest, files: ["index.ts", "src", "README.md", "assets/a.svg"] } });
  assert.throws(() => npmPack(tool), /README\.md shows assets\/b\.svg/);
});

test("a vendored file whose package is not installed stops the packing", (t) => {
  const tool = plugin(t);
  writeFiles(tool, {
    "package.json": { name: NAME, version: "0.0.1", files: ["index.ts"], orbit: { vendor: { missing: ["a.js"] } } },
  });
  assert.throws(() => npmPack(tool), /missing is not installed; run npm ci first/);
});

test("npm's answer is read as npm 11's array and as npm 12's object", () => {
  const entry = { name: NAME, filename: "a.tgz", files: [] };
  assert.deepEqual([packEntry(JSON.stringify([entry])), packEntry(JSON.stringify({ [NAME]: entry }))], [entry, entry]);
  assert.throws(() => packEntry("{}"), /no package entry/);
});

test("an end-to-end test gets the package under node_modules, where Node strips no types", (t) => {
  const tool = plugin(t);
  mkdirSync(join(tool, "node_modules"), { recursive: true });
  const folder = packedTool(tool);
  assert.match(folder, /node_modules\/@orbit-labs-ai\/pi-sample$/);
  assert.equal(readFileSync(join(folder, "src/kit/deep/deep.ts"), "utf8"), "export const deep = 1;\n");
  assert.equal(packedTool(tool), folder, "once per process");
});

test("literal lazy imports, worker entry points and allowed pictures reach the actual tarball", (t) => {
  const tool = plugin(t);
  const pkg = readJson(join(tool, "package.json"));
  pkg.files[pkg.files.indexOf("assets")] = "assets/*.svg";
  pkg.orbit.entries = ["src/worker.ts"];
  writeFiles(tool, {
    "package.json": pkg,
    "src/main.ts": "export const load = () => import(\x60./kit/deep/deep.ts\x60); // import './kit/unused.ts'",
    "src/worker.ts": "import './kit/used.ts';",
    "assets/no.png": "not allowed",
  });
  const files = npmPack(tool).files.map((f) => f.path);
  assert.ok(files.includes("assets/a.svg"));
  assert.ok(files.includes("src/kit/deep/deep.ts"));
  assert.ok(files.includes("src/kit/used.ts"));
  assert.ok(!files.includes("src/kit/unused.ts"));
  assert.ok(!files.includes("assets/no.png"));
});

test("a backtick-only import reaches a kit module that static imports do not", (t) => {
  const tool = plugin(t);
  writeFiles(tool, { "src/main.ts": "export const load=()=>import(\x60./kit/deep/deep.ts\x60);" });
  assert.ok(npmPack(tool).files.some((f) => f.path === "src/kit/deep/deep.ts"));
});

for (const [request, reason] of [
  ["import(\x60./kit/\x24{name}.ts\x60)", /dynamic import/],
  ['import "./kit/missing.ts"', /missing.ts/],
  ['import "viewer"', /viewer.*dependency/],
  ['require("missing-package")', /missing-package.*dependency/],
  ['import.meta.resolve("missing-font")', /missing-font.*dependency/],
])
  test("an unsupplied runtime import prevents packing: " + request, (t) => {
    const tool = plugin(t);
    writeFiles(tool, { "src/main.ts": request });
    assert.throws(() => npmPack(tool), reason);
  });

test("the installed package can resolve a declared dependency but not a checkout-only one", (t) => {
  const tool = plugin(t);
  const manifest = readJson(join(tool, "package.json"));
  writeFiles(tool, {
    "package.json": { ...manifest, dependencies: { prod: "1.0.0" } },
    "node_modules/prod/package.json": { name: "prod", main: "index.js" },
    "node_modules/prod/index.js": "",
    "node_modules/viewer/index.js": "",
    "src/main.ts": 'import "prod";',
  });
  const require = createRequire(join(packedTool(tool), "index.ts"));
  assert.match(require.resolve("prod"), /prod\/index.js$/);
  assert.throws(() => require.resolve("viewer"), /Cannot find module/);
});

test("an extra Pi extension and a URL worker can require their own kit modules", async (t) => {
  const tool = plugin(t);
  const manifest = readJson(join(tool, "package.json"));
  writeFiles(tool, {
    "package.json": { ...manifest, pi: { extensions: ["./index.ts", "./src/extra.ts"] } },
    "index.ts": 'export { deep as default } from "./src/kit/used.ts";',
    "src/extra.ts":
      'import { deep } from "./kit/used.ts"; export default [deep, new URL("kit/unused.ts",import.meta.url)];',
  });
  const files = npmPack(tool).files.map((f) => f.path);
  assert.ok(!files.includes("src/kit/used.ts"));
  assert.ok(files.includes("src/kit/unused.ts"));
  const target = stage(tool, tempDir(t));
  const main = await import(pathToFileURL(join(target, "index.ts")));
  const extra = await import(pathToFileURL(join(target, "src/extra.ts")));
  assert.equal(main.default, 1);
  assert.deepEqual(extra.default, [1, pathToFileURL(join(target, "src/kit/unused.ts"))]);
});

test("a dependency that is declared but not installed stops the pack", (t) => {
  const tool = plugin(t);
  writeFiles(tool, {
    "package.json": { ...readJson(join(tool, "package.json")), dependencies: { absent: "1.0.0" } },
    "src/main.ts": 'import "absent";',
  });
  assert.throws(() => npmPack(tool), /absent is not installed/);
});
