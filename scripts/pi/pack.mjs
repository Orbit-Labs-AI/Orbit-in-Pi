#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { buildSync } from "esbuild";
import { ResolverFactory } from "oxc-resolver";
import { isMain, print, runMain, toolArgument } from "./cli.mjs";
import { isFile, ModuleGraph, walk } from "./imports.mjs";
import { bundleExtensions } from "./pack-extension.mjs";
import { BUNDLE, bundle } from "./rules/bundle.mjs";
import { runtime, listedFiles, packageName, packageRoot } from "./runtime.mjs";

const KIT = join("src", "kit");

function copy(from, to) {
  mkdirSync(dirname(to), { recursive: true });
  cpSync(from, to, { recursive: true, filter: (path) => !lstatSync(path).isSymbolicLink() });
}

/**
 * Files of development dependencies the package ships itself, as `orbit.vendor` lists them: a browser build of a few
 * megabytes instead of a dependency tree of a hundred.
 */
export function stageVendor(toolDir, target, vendor = {}) {
  for (const [name, files] of Object.entries(vendor)) {
    const root = realpathSync(packageRoot(toolDir, name));
    for (const file of listedFiles(root, files)) copy(join(root, file), join(target, "vendor", name, file));
  }
}

/** Assets keep their bytes. JavaScript keeps its package-relative directory so it still resolves beside them. */
function bundleEntries(toolDir, target, bundle) {
  const resolver = new ResolverFactory({ conditionNames: ["node", "import", "node-addons", "module-sync"] });
  const engines = new Map();
  for (const name of Object.keys(bundle))
    engines.set(name, { root: realpathSync(packageRoot(toolDir, name)), points: new Map(), used: false });
  function entry(name, { specifier, resolveOnly }) {
    const engine = engines.get(name);
    engine.used = true;
    const { root, points } = engine;
    const { path, error } = resolver.sync(toolDir, specifier);
    if (error || !path.startsWith(root + sep))
      throw new Error(`Cannot bundle ${specifier}: ${error ?? "outside package"}`);
    const file = relative(root, path);
    const asset = join("vendor", name, file);
    if (resolveOnly && isFile(join(target, asset))) return asset;
    const output = file.replace(/\.[cm]?[jt]sx?$/, "");
    if (output === file) throw new Error(`${specifier}: list the resolved asset ${file} in orbit.bundle.`);
    if (points.has(output) && points.get(output) !== path)
      throw new Error(`Two entries of ${name} would write ${output}.mjs.`);
    points.set(output, path);
    return join("vendor", name, output + ".mjs");
  }
  return { engines, entry };
}

/** Keep a package's ESM entry points separate so a worker or a lazy import loads only its own code. */
function stageModules(toolDir, target, modules, graph, bundle) {
  const { engines, entry } = bundleEntries(toolDir, target, bundle);
  const built = new Map();
  for (const [source, file] of modules) {
    const edits = new Map();
    for (const edge of graph.read(source).edges) {
      const { specifier, typeOnly, start, end } = edge;
      const name = packageName(specifier);
      if (typeOnly || !Object.hasOwn(bundle, name)) continue;
      if (start === undefined || specifier.split(/[\\/]/).includes(".."))
        throw new Error(`${file}: use a literal ESM import for ${specifier}.`);
      const path = relative(dirname(file), entry(name, edge)).split(sep).join("/");
      edits.set(start, { start, end, path: path.startsWith(".") ? path : "./" + path });
    }
    if (!edits.size) continue;
    let text = readFileSync(source, "utf8");
    for (const { start, end, path } of [...edits.values()].sort((a, b) => b.start - a.start))
      text = text.slice(0, start) + JSON.stringify(path) + text.slice(end);
    writeFileSync(join(target, file), text);
  }

  const allowed = [...engines.values()];
  for (const [name, { root, points }] of engines) {
    if (
      !walk(join(target, "vendor", name)).some((path) =>
        /^(?:licen[cs]e|third_party_notices)(?:\.\w+)?$/i.test(basename(path)),
      )
    )
      throw new Error(`Missing license or third-party notices for ${name}.`);
    if (!points.size) continue;
    const { metafile, outputFiles } = buildSync({
      // The names of chunks depend on the paths from here, which must not say where this checkout lies.
      absWorkingDir: root,
      entryPoints: Object.fromEntries(points),
      outdir: join(target, "vendor", name),
      outExtension: { ".js": ".mjs" },
      platform: "node",
      target: "node22",
      format: "esm",
      bundle: true,
      // A plug-in such as mhchem must register with the same KaTeX instance that renders the formula.
      splitting: true,
      minify: true,
      legalComments: "inline",
      banner: { js: "/*! Bundled and minified for Orbit in Pi. See the accompanying license or notices. */" },
      metafile: true,
      write: false,
    });
    // The license covers this installation, never another version nested below it.
    for (const input of Object.keys(metafile.inputs)) {
      const path = realpathSync(resolve(root, input));
      const owner = allowed.find(
        ({ root }) => path.startsWith(root + sep) && !relative(root, path).split(sep).includes("node_modules"),
      );
      if (!owner) throw new Error(`Unlisted bundled dependency: ${input}. Review its license and notices.`);
      owner.used = true;
    }
    for (const { path, text } of outputFiles) {
      const { imports, entryPoint } = metafile.outputs[relative(root, path).split(sep).join("/")];
      built.set(relative(target, path), Boolean(entryPoint));
      for (const item of imports)
        if (item.external && !isBuiltin(item.path)) throw new Error(`Unlisted bundled dependency: ${item.path}.`);
      // A CommonJS engine may still require Node builtins when an ESM worker runs it.
      const prelude = imports.some(({ kind }) => kind === "require-call")
        ? 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);\n'
        : "";
      if (existsSync(path)) throw new Error(`Bundled module would overwrite ${relative(target, path)}.`);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, prelude + text);
    }
  }
  for (const [name, { used }] of engines)
    if (!used) throw new Error(`No runtime import of orbit.bundle package: ${name}`);
  return built;
}

/** npm shows a README outside the repository, where a relative picture leads nowhere. */
export function withPublicPictures(markdown, { name, version }) {
  const base = `https://cdn.jsdelivr.net/npm/${name}@${version}`;
  return markdown
    .replace(/(\]\()\.\/(assets\/[^)\s]+)/g, (_match, open, path) => `${open}${base}/${path}`)
    .replace(/((?:src|srcset)=")\.\/(assets\/[^"\s]+)/g, (_match, open, path) => `${open}${base}/${path}`);
}

/** A guide links documents of the repository that its package does not carry; from npm they are read on GitHub. */
export function withPublicLinks(markdown, { repository }, carried) {
  const base = new URL(
    `${repository.url.replace(/^git\+|\.git$/g, "")}/blob/main/${repository.directory ? `${repository.directory}/` : ""}`,
  );
  return markdown.replace(
    /(\]\()((?!#|[a-z][a-z\d+.-]*:|\/)[^)\s#]+)(#[^)\s]*)?(?=\))/gi,
    (whole, open, path, anchor = "") => (carried(path) ? whole : `${open}${new URL(path, base)}${anchor}`),
  );
}

/** Lays out what npm publishes: the listed files, the kit modules in use and the vendored files. */
export function stage(toolDir, target, required = new Set()) {
  toolDir = realpathSync(toolDir);
  const manifest = JSON.parse(readFileSync(join(toolDir, "package.json"), "utf8"));
  const listed = listedFiles(toolDir, manifest.files);
  for (const entry of listed) copy(join(toolDir, entry), join(target, entry));
  const { private: _private, scripts: _scripts, devDependencies: _dev, orbit: _orbit, ...published } = manifest;
  if (manifest.name === BUNDLE) {
    const { folders, problems } = bundle(toolDir, manifest);
    if (problems.length) throw new Error(problems.map(({ message }) => message).join("\n"));
    published.dependencies = {};
    for (const folder of folders) {
      const nested = new Set(["package.json"]);
      stage(join(toolDir, folder), join(target, folder), nested);
      const plugin = JSON.parse(readFileSync(join(target, folder, "package.json"), "utf8"));
      Object.assign(published.dependencies, plugin.dependencies);
      for (const file of nested) required.add(`${folder}/${file}`);
    }
    published.files = [...published.files, ...folders];
  } else {
    const { vendor, bundle: engines } = manifest.orbit ?? {};
    for (const name of Object.keys(engines ?? {}))
      if (Object.hasOwn(vendor ?? {}, name))
        throw new Error(`${name} cannot appear in both orbit.vendor and orbit.bundle.`);
    stageVendor(toolDir, target, { ...vendor, ...engines });
    if (vendor || engines) published.files = [...new Set([...published.files, "vendor"])];
    const graph = new ModuleGraph(toolDir);
    const modules = runtime(toolDir, manifest, { listed, graph });
    for (const [source, file] of modules) {
      if (file.startsWith(KIT + sep)) copy(source, join(target, file));
      if (!existsSync(join(target, file))) throw new Error(`Missing runtime file from files: ${file}`);
    }
    const built = engines ? stageModules(toolDir, target, modules, graph, engines) : new Map();
    if (engines) {
      for (const name of Object.keys(engines))
        for (const field of ["dependencies", "optionalDependencies", "peerDependencies", "peerDependenciesMeta"])
          delete published[field]?.[name];
    }
    if (manifest.pi?.extensions?.length) {
      bundleExtensions(target, { graph, modules, manifest, published, built });
      published.files = [...new Set([...published.files, "dist"])];
    }
    for (const file of modules.values()) required.add(file.split(sep).join("/"));
    for (const folder of ["vendor", "dist"])
      for (const path of walk(join(target, folder))) required.add(relative(target, path).split(sep).join("/"));
  }
  writeFileSync(join(target, "package.json"), `${JSON.stringify(published, null, 2)}\n`);
  for (const name of listed.filter((entry) => /^README[^/]*\.md$/.test(entry))) {
    const markdown = readFileSync(join(target, name), "utf8");
    // npm shows these pictures from the package itself.
    for (const [path] of markdown.matchAll(/(?<=[("]\.\/)assets\/[^)"\s]+/g))
      if (!existsSync(join(target, path)))
        throw new Error(`${name} shows ${path}, which "files" in package.json leaves out.`);
    const linked = manifest.repository
      ? withPublicLinks(markdown, manifest, (path) => existsSync(join(target, path)))
      : markdown;
    writeFileSync(join(target, name), withPublicPictures(linked, manifest));
  }
  return target;
}

/** npm 11 prints an array, npm 12 an object keyed by package name. */
export function packEntry(output) {
  const parsed = JSON.parse(output);
  const entry = Array.isArray(parsed) ? parsed[0] : Object.values(parsed ?? {})[0];
  if (!entry || !Array.isArray(entry.files)) throw new Error("npm pack --json printed no package entry.");
  return entry;
}

/** Packs a tool as it is published and returns npm's entry; without a destination only the files are listed. */
export function npmPack(toolDir, { destination } = {}) {
  const dir = mkdtempSync(join(tmpdir(), `pack-${basename(toolDir)}-`));
  try {
    const required = new Set();
    stage(toolDir, dir, required);
    const args = [
      "pack",
      "--json",
      "--ignore-scripts",
      ...(destination ? ["--pack-destination", destination] : ["--dry-run"]),
    ];
    const entry = packEntry(
      execFileSync("npm", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }),
    );
    const packed = new Set(entry.files.map(({ path }) => path));
    for (const file of required) if (!packed.has(file)) throw new Error(`npm excluded runtime file: ${file}`);
    return entry;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) {
  await runMain((argv) => {
    const toolDir = toolArgument(argv);
    const entry = npmPack(toolDir, { destination: process.cwd() });
    print(
      `${entry.filename}: ${entry.files.length} files, ${(entry.unpackedSize / 1024 / 1024).toFixed(1)} MB unpacked`,
    );
    return 0;
  });
}
