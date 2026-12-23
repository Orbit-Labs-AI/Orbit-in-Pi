import assert from "node:assert/strict";
import { mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import test from "node:test";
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
      orbit: { vendor: { viewer: ["dist/viewer.min.js", "LICENSE"] } },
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

test("an extra Pi extension and a URL worker can require their own kit modules", (t) => {
  const tool = plugin(t);
  const manifest = readJson(join(tool, "package.json"));
  writeFiles(tool, {
    "package.json": { ...manifest, pi: { extensions: ["./index.ts", "./src/extra.ts"] } },
    "src/main.ts": "export const main=1;",
    "src/extra.ts": 'import "./kit/used.ts"; new URL("kit/unused.ts",import.meta.url);',
  });
  const files = npmPack(tool).files.map((f) => f.path);
  assert.ok(files.includes("src/kit/used.ts"));
  assert.ok(files.includes("src/kit/unused.ts"));
});

test("a dependency that is declared but not installed stops the pack", (t) => {
  const tool = plugin(t);
  writeFiles(tool, {
    "package.json": { ...readJson(join(tool, "package.json")), dependencies: { absent: "1.0.0" } },
    "src/main.ts": 'import "absent";',
  });
  assert.throws(() => npmPack(tool), /absent is not installed/);
});
