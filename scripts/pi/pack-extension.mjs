import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { basename, dirname, join, normalize, relative, sep } from "node:path";
import { buildSync, transformSync } from "esbuild";
import { HOST_PACKAGES } from "./host.mjs";
import { closure, ModuleGraph } from "./imports.mjs";
import { packageName, separateEntries } from "./runtime.mjs";

const slash = (path) => path.split(sep).join("/");
const DIST = "dist";

/**
 * Only Pi knows how to supply its host modules, including when they are embedded in a binary. A chunk is named by its
 * content, so one that is gone means that the package was replaced under a running Pi.
 */
function loaderSource(name, hosted, entry) {
  const folder = slash(relative(dirname(entry), DIST)) || ".";
  const gone = `${name} was updated or removed while Pi ran. Run /reload, or install it again if that does not help.`;
  return `// Built from the repository sources by scripts/pi/pack.mjs.
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join } from "node:path";
${hosted.map((name, i) => `import * as host${i} from ${JSON.stringify(name)};`).join("\n")}

const native = createRequire(import.meta.url);
const folder = fileURLToPath(new URL(${JSON.stringify(folder + "/")}, import.meta.url));
const url = (file) => pathToFileURL(join(folder, "..", file)).href;
const modules = new Map([
${hosted.map((name, i) => `  [${JSON.stringify(name)}, { exports: host${i} }],`).join("\n")}
]);

function load(id) {
  if (modules.has(id)) return modules.get(id).exports;
  if (!id.startsWith("./")) return native(id);
  const path = join(folder, id);
  // Node remembers a resolved path without looking whether it is still there.
  if (!existsSync(path)) throw new Error(${JSON.stringify(gone)});
  const file = native.resolve(path);
  const mod = { exports: {} };
  modules.set(id, mod);
  try {
    const run = native(file);
    delete native.cache[file];
    run(load, mod, url);
    return mod.exports;
  } catch (error) {
    modules.delete(id);
    throw error;
  }
}
`;
}

/** Workers import an engine as ESM beside its assets. All its entry points share one instance in that worker. */
function engineSource(file, chunk, names) {
  const loader = slash(relative(dirname(file), join(DIST, "engines.mjs")));
  return [
    `import { load } from ${JSON.stringify(loader)};`,
    `const api = load(${JSON.stringify("./" + chunk)});`,
    ...names.map(
      (name, i) => `const v${i} = api[${JSON.stringify(name)}]; export { v${i} as ${JSON.stringify(name)} };`,
    ),
    "",
  ].join("\n");
}

/** The cache holds a factory only during require(). Each extension load runs it with its own module graph. */
function writeChunk(file, text, minify) {
  const { code } = transformSync(text, {
    format: "cjs",
    minify,
    platform: "node",
    target: "node22",
    supported: { "dynamic-import": false },
    legalComments: "inline",
    logOverride: { "empty-import-meta": "error" },
    // Parentheses tell V8 to compile the factory body while Node is still collecting code for the disk cache. Modules are
    // strict, and esbuild does not say so when it turns them into functions.
    banner: 'module.exports = (function (require, module, __orbitUrl) { "use strict";',
    footer: "});",
  });
  writeFileSync(file, code, { flag: "wx" });
}

/** A URL names the original module, even when its code moves into a chunk. Never rewrite string literals or comments. */
function placeUrls(target, inputs) {
  const staged = new ModuleGraph(target);
  const originals = new Map();
  for (const output of inputs) {
    const file = join(target, output);
    let text = readFileSync(file, "utf8");
    if (!/\bimport\s*\.\s*meta\b/.test(text)) continue;
    originals.set(file, text);
    for (const { start, end, resolve } of staged.read(file).meta.toReversed()) {
      if (resolve !== undefined && !resolve.startsWith("."))
        throw new Error(`${output}: import.meta.resolve needs a local file or an orbit.bundle asset: ${resolve}`);
      const path = resolve === undefined ? output : join(dirname(output), resolve);
      text = text.slice(0, start) + `__orbitUrl(${JSON.stringify(slash(path))})` + text.slice(end);
    }
    writeFileSync(file, text);
  }
  return originals;
}

function standalone(graph, modules, manifest) {
  const roots = [...separateEntries(manifest), ...(manifest.orbit?.contracts ?? [])].map((path) =>
    join(graph.root, path),
  );
  for (const file of modules.keys()) {
    for (const edge of graph.read(file).edges)
      if ((edge.url || edge.resolveOnly) && edge.target) roots.push(edge.target);
  }
  return closure(roots, (file) => graph.imports(file));
}

/** esbuild splits only ESM. Lower each piece separately so Node can replace the whole graph on reload. */
function compile(target, entryPoints, built, published) {
  // esbuild names its files by their real path, and the temporary folder of macOS is a link.
  const root = realpathSync(target);
  const { outputFiles, metafile } = buildSync({
    absWorkingDir: root,
    entryPoints,
    entryNames: "[name]-[hash]",
    outdir: DIST,
    outExtension: { ".js": ".cjs" },
    chunkNames: "[name]-[hash]",
    bundle: true,
    splitting: true,
    write: false,
    metafile: true,
    packages: "external",
    platform: "node",
    target: "node22",
    format: "esm",
    legalComments: "inline",
  });
  const hosted = new Set();
  for (const output of Object.values(metafile.outputs)) {
    for (const { external, path } of output.imports) {
      if (!external || isBuiltin(path)) continue;
      const name = packageName(path);
      if (HOST_PACKAGES.includes(name)) hosted.add(path);
      else if (!published.dependencies?.[name] && !published.optionalDependencies?.[name])
        throw new Error(`Unexpected external dependency in the packed extension: ${path}`);
    }
  }
  mkdirSync(join(target, DIST), { recursive: true });
  const chunks = new Map();
  for (const { path, text } of outputFiles) {
    const output = metafile.outputs[slash(relative(root, path))];
    if (output.entryPoint) chunks.set(normalize(output.entryPoint), { name: basename(path), exports: output.exports });
    const vendor = Object.keys(output.inputs).every((file) => built.has(normalize(file)));
    writeChunk(path, text, vendor);
  }
  for (const entry of entryPoints) if (!chunks.has(entry)) throw new Error(`No bundled entry for ${entry}`);
  return { chunks, hosted: [...hosted].sort() };
}

/** The engine code is already in dist/. Leave just its ESM interface beside the worker's assets. */
function linkEngines(target, name, built, chunks) {
  const loader = join(DIST, "engines.mjs");
  writeFileSync(join(target, loader), loaderSource(name, [], loader) + "export { load };\n", { flag: "wx" });
  for (const [file, entry] of built) {
    const path = join(target, file);
    if (!entry) rmSync(path);
    else {
      const chunk = chunks.get(file);
      writeFileSync(path, engineSource(file, chunk.name, chunk.exports));
    }
  }
}

export function bundleExtensions(target, { graph, modules, manifest, published, built }) {
  const entries = manifest.pi.extensions.map((path) => normalize(path));
  const engines = [...built.keys()].filter((file) => built.get(file));
  const keep = standalone(graph, modules, manifest);
  const inputs = [...modules].filter(([source]) => graph.read(source).meta.length).map(([, file]) => file);
  const originals = placeUrls(target, [...inputs, ...built.keys()]);
  const { chunks, hosted } = compile(target, [...entries, ...engines], built, published);
  if (engines.length) linkEngines(target, manifest.name, built, chunks);
  for (const [source, file] of modules) {
    const path = join(target, file);
    if (entries.includes(file)) {
      const chunk = chunks.get(file);
      if (!chunk.exports.includes("default")) throw new Error(`Missing default export for Pi extension: ${file}`);
      const loader = loaderSource(manifest.name, hosted, file);
      writeFileSync(path, loader + `export default load(${JSON.stringify("./" + chunk.name)}).default;\n`);
    } else if (!keep.has(source)) {
      rmSync(path);
      modules.delete(source);
    } else if (originals.has(path)) writeFileSync(path, originals.get(path));
  }
}
