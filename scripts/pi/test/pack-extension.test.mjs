import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { Script } from "node:vm";
import { host } from "../host.mjs";
import { stage } from "../pack.mjs";
import { readJson, tempDir, writeFiles } from "./support.mjs";

const manifest = {
  name: "@orbit-labs-ai/pi-fixture",
  version: "0.0.1",
  files: ["pi", "src"],
  type: "module",
  pi: { extensions: ["./pi/index.ts"] },
};
const entry = "pi/index.ts";

test("a broken Pi entry fails at pack time rather than disappearing on install", (t) => {
  const source = writeFiles(tempDir(t), {
    "package.json": manifest,
    [entry]: 'export { run } from "../src/application.ts";',
    "src/application.ts": "export function run() {}",
  });
  assert.throws(() => stage(source, tempDir(t)), /Missing default export.*pi[\\/]index\.ts/);
});

test("a package is built in a folder that is reached through a link, as the temporary one of macOS is", (t) => {
  const source = writeFiles(tempDir(t), {
    "package.json": { ...manifest, files: ["pi"] },
    [entry]: "export default () => {};",
  });
  const link = join(tempDir(t), "link");
  symlinkSync(tempDir(t), link);
  assert.equal(readdirSync(join(stage(source, link), "dist")).length, 1);
});

test("a packed module is as strict as its source: a forbidden write fails instead of being dropped", async (t) => {
  const source = writeFiles(tempDir(t), {
    "package.json": { ...manifest, files: ["pi"] },
    [entry]: "export default () => void (Object.freeze({ kept: 1 }).kept = 2);",
  });
  const { default: write } = await import(pathToFileURL(join(stage(source, tempDir(t)), entry)));
  assert.throws(write, TypeError);
});

test("V8 can cache the chunk body before require returns, not just a wrapper", (t) => {
  const values = Array.from({ length: 256 }, (_, i) => `sample${i}`);
  const source = writeFiles(tempDir(t), {
    "package.json": { ...manifest, files: ["pi"] },
    [entry]: `export default ${JSON.stringify(values)};`,
  });
  const dir = join(stage(source, tempDir(t)), "dist");
  const [chunk] = readdirSync(dir);
  const script = new Script(readFileSync(join(dir, chunk), "utf8"));
  const module = {};
  script.runInNewContext({ module });
  const cached = script.createCachedData().length;
  const instance = {};
  module.exports(undefined, instance);
  assert.deepEqual([...instance.exports.default], values);
  assert.ok(cached > script.createCachedData().length / 2, "most of the compiled code should be cacheable at load");
});

test("each load owns its eager and late chunks, even with an embedded Pi and an in-place update", async (t) => {
  const source = writeFiles(tempDir(t), {
    "package.json": manifest,
    [entry]: `
      import { state } from "../src/state.ts";
      import { label } from "@earendil-works/pi-ai/providers/all";
      export default () => ({ label, state, open: () => import("../src/late.ts") });
    `,
    "src/state.ts": 'export const state = { version: "before", opens: 0 };',
    "src/late.ts": `
      import { state } from "./state.ts";
      state.opens++;
      export { state };
      export function fail() { throw new Error("a useful location"); }
    `,
  });
  const target = stage(source, join(tempDir(t), "node_modules", "test #1%"));
  const index = join(target, entry);
  const native = createRequire(host().sdkEntry);
  const { createJiti } = native("jiti");
  const load = async (label) => {
    const jiti = createJiti(import.meta.url, {
      moduleCache: false,
      tryNative: false,
      virtualModules: { "@earendil-works/pi-ai/providers/all": { label } },
    });
    return (await jiti.import(index)).default();
  };
  const first = await load("first");
  assert.deepEqual(first.state, { version: "before", opens: 0 });
  const dist = join(target, "dist");
  for (const name of readdirSync(dist)) {
    const file = join(dist, name);
    const original = readFileSync(file, "utf8");
    writeFileSync(file, original.replace('"before"', '"after"'));
  }
  const next = await load("next");
  assert.deepEqual([first.label, next.label], ["first", "next"]);
  assert.deepEqual(next.state, { version: "after", opens: 0 });
  const [a, b, again] = await Promise.all([first.open(), next.open(), first.open()]);
  assert.equal(a.state, first.state);
  assert.equal(again.state, first.state);
  assert.equal(b.state, next.state);
  assert.deepEqual([a.state.opens, b.state.opens], [1, 1]);
  assert.deepEqual(
    Object.keys(native.cache).filter((file) => file.startsWith(dist)),
    [],
  );
  assert.throws(b.fail, (error) => {
    const [, file, line] = error.stack.match(/at fail \((.+\.cjs):(\d+):\d+\)/);
    assert.match(readFileSync(file, "utf8").split("\n")[Number(line) - 1], /throw new Error/);
    return true;
  });
});

test("a Pi that outlives an update of its package says how to load the new one, not which chunk is gone", async (t) => {
  const source = writeFiles(tempDir(t), {
    "package.json": manifest,
    [entry]: 'export default () => import("../src/late.ts");',
    "src/late.ts": "export const late = true;",
  });
  const target = stage(source, tempDir(t));
  const url = pathToFileURL(join(target, entry)).href;
  // Used before a /reload, a chunk has a path that Node remembers without looking again.
  const { default: before } = await import(url);
  await before();
  const { default: open } = await import(url + "?reloaded");
  for (const name of readdirSync(join(target, "dist"))) rmSync(join(target, "dist", name));
  await assert.rejects(open(), /@orbit-labs-ai\/pi-fixture was updated or removed[^]*\/reload[^]*install it again/);
});

test("a chunk that failed while it loaded is loaded anew, not handed out half done", async (t) => {
  const source = writeFiles(tempDir(t), {
    "package.json": manifest,
    [entry]: 'export default (ready) => { globalThis.fixtureReady = ready; return import("../src/late.ts"); };',
    "src/late.ts": 'if (!globalThis.fixtureReady) throw new Error("not yet"); export const late = true;',
  });
  const { default: open } = await import(pathToFileURL(join(stage(source, tempDir(t)), entry)));
  t.after(() => delete globalThis.fixtureReady);
  await assert.rejects(open(false), /not yet/);
  assert.equal((await open(true)).late, true);
});

test("an extension imports only what Pi or its own dependencies supply, not a peer nobody installs", (t) => {
  const source = writeFiles(tempDir(t), {
    "package.json": { ...manifest, files: ["pi"], peerDependencies: { ink: "1.0.0" } },
    [entry]: 'import "ink"; export default () => {};',
    "node_modules/ink/package.json": { name: "ink", main: "index.js" },
    "node_modules/ink/index.js": "",
  });
  assert.throws(() => stage(source, tempDir(t)), /Unexpected external dependency.*ink/);
});

test("the extension, a worker and a command share code but keep their own module URLs and engine assets", async (t) => {
  const tool = writeFiles(tempDir(t), {
    "package.json": {
      ...manifest,
      bin: { fixture: "src/cli.mjs" },
      dependencies: { shapes: "1.0.0" },
      orbit: { bundle: { shapes: ["LICENSE", "skin.css"] } },
    },
    [entry]: `
      import { here, style } from "../src/address.mjs";
      import { shape } from "shapes";
      export default { here, shape, style, worker: new URL("../src/worker.mjs", import.meta.url) };
    `,
    "src/address.mjs": `
      export const here = [import.meta.url, "import.meta.url"];
      export const style = import.meta.resolve("shapes/skin.css");
    `,
    "src/worker.mjs": 'export { here } from "./address.mjs";',
    "src/cli.mjs": 'export { style } from "./address.mjs";',
    "node_modules/shapes/package.json": { name: "shapes", main: "index.js" },
    "node_modules/shapes/index.js": 'export const shape = "circle";',
    "node_modules/shapes/skin.css": "circle {}",
    "node_modules/shapes/LICENSE": "MIT",
  });
  const target = stage(tool, join(tempDir(t), "example #2"));
  const url = (file) => pathToFileURL(join(target, file));
  const { default: extension } = await import(url(entry));
  const worker = await import(extension.worker);
  const cli = await import(url("src/cli.mjs"));
  assert.deepEqual(extension.here, [url("src/address.mjs").href, "import.meta.url"]);
  assert.deepEqual(worker.here, extension.here);
  assert.equal(extension.style, cli.style);
  assert.equal(readFileSync(new URL(extension.style), "utf8"), "circle {}");
  assert.equal(extension.shape, "circle");
  assert.deepEqual(readJson(join(target, "package.json")).dependencies, {});
  assert.ok(!existsSync(join(target, "node_modules")));
});
