import { existsSync, realpathSync, globSync, lstatSync } from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import { isAbsolute, join, relative, sep } from "node:path";
import { HOST_PACKAGES } from "./host.mjs";
import { closure, ModuleGraph, isFile } from "./imports.mjs";

const KIT = join("src", "kit");
const inside = (root, file) => file.startsWith(root + sep);

export function packageRoot(toolDir, name, { optional = false } = {}) {
  const resolve = createRequire(join(toolDir, "package.json")).resolve;
  const root = resolve
    .paths(name)
    ?.map((path) => join(path, name))
    .find((path) => existsSync(join(path, "package.json")));
  if (!root && !optional) throw new Error(`${name} is not installed; run npm ci first.`);
  return root;
}

export function listedFiles(toolDir, patterns) {
  const files = new Set();
  for (const pattern of patterns) {
    if (!pattern || isAbsolute(pattern) || pattern.startsWith("!") || pattern.split(/[\\/]/).includes(".."))
      throw new Error(`Unsupported files pattern: ${pattern}`);
    const matches = globSync(pattern, { cwd: toolDir, exclude: ["node_modules/**", ".git/**"] });
    if (!matches.length) throw new Error(`files lists ${pattern}, which does not exist.`);
    for (const item of matches) {
      const file = join(toolDir, item);
      if (!inside(toolDir, file) || lstatSync(file).isSymbolicLink() || !inside(toolDir, realpathSync(file)))
        throw new Error(`Invalid files entry: ${item}`);
      files.add(item);
    }
  }
  return [...files];
}

export function packageName(specifier) {
  return specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");
}

function checkDependency(toolDir, manifest, specifier) {
  if (isBuiltin(specifier)) return;
  const name = packageName(specifier);
  if (HOST_PACKAGES.includes(name) && name !== "@types/node") return;
  if (
    ![manifest.dependencies, manifest.optionalDependencies, manifest.peerDependencies].some(
      (list) => list && Object.hasOwn(list, name),
    )
  )
    throw new Error(`${specifier} is not a declared runtime dependency.`);
  packageRoot(toolDir, name);
}

export function separateEntries(manifest) {
  const bin = typeof manifest.bin === "string" ? [manifest.bin] : Object.values(manifest.bin ?? {});
  return [...(manifest.orbit?.entries ?? []), ...bin, ...(manifest.main ? [manifest.main] : [])];
}

export function runtime(
  toolDir,
  manifest,
  { graph = new ModuleGraph(toolDir), listed = listedFiles(toolDir, manifest.files) } = {},
) {
  const link = join(toolDir, KIT);
  const kit = existsSync(link) ? realpathSync(link) : undefined;
  const roots = [...separateEntries(manifest), ...(manifest.pi?.extensions ?? [])];
  if (isFile(join(toolDir, "index.ts"))) roots.push("index.ts");
  const entries = roots.map((file) => join(toolDir, file));
  const files = new Map();
  for (const file of closure(entries, (file) => graph.imports(file))) {
    if (!isFile(file)) throw new Error(`Missing entry: ${file}`);
    const output = kit && inside(kit, file) ? join(KIT, relative(kit, file)) : relative(toolDir, file);
    if (output.startsWith("..")) throw new Error(`Runtime file outside package: ${file}`);
    if (!listed.some((entry) => entry === output || inside(entry, output)))
      throw new Error(`Missing runtime file from files: ${output}`);
    files.set(file, output);
    const info = graph.read(file);
    if (info.problems.length) throw new Error(`${output}: ${info.problems.join("; ")}`);
    for (const { target, missing, specifier, typeOnly } of info.edges) {
      if (missing) throw new Error(`${output}: missing module ${specifier}`);
      if (!target && !typeOnly) checkDependency(toolDir, manifest, specifier);
    }
  }
  return files;
}
