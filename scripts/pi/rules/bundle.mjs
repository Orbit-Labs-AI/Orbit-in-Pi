import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { violation } from "./tool.mjs";

export const BUNDLE = "@orbit-labs-ai/orbit-in-pi";

/** pi.dev lists a package by its keyword and shows its picture, which jsDelivr serves from the npm package. */
function gallery(folder, { name, keywords = [], pi = {} }) {
  const base = `https://cdn.jsdelivr.net/npm/${name}/`;
  const shown = pi.image?.startsWith(base) && existsSync(join(folder, pi.image.slice(base.length)));
  return [
    ...(keywords.includes("pi-package") ? [] : ["The gallery of pi.dev needs the keyword pi-package."]),
    ...(shown ? [] : [`pi.image must be ${base}<a picture in the package>.`]),
  ];
}

export function bundle(root, manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))) {
  const problems = [];
  const folders = [];
  const report = (message, file = "package.json") => problems.push(violation("package/bundle", file, message));
  if (manifest.name !== BUNDLE) report(`Expected the package name ${BUNDLE}.`);
  if (manifest.private !== true) report("The source package must be private.");
  for (const problem of gallery(root, manifest)) report(problem);
  for (const entry of manifest.files ?? [])
    if (!/^(?:LICENSE|assets|(?:README|CHANGELOG)(?:\.zh-CN)?\.md)$/.test(entry))
      report(`Do not copy ${entry} from the checkout into the bundle.`);
  const extensions = new Set(manifest.pi?.extensions ?? []);
  if (extensions.size !== manifest.pi?.extensions?.length) report("Duplicate or missing pi.extensions.");
  const dependencies = new Set();
  for (const item of readdirSync(join(root, "Pi"), { withFileTypes: true })) {
    if (!item.isDirectory() || item.name === "kit" || item.name.startsWith(".")) continue;
    const folder = `Pi/${item.name}`;
    const file = `${folder}/package.json`;
    if (!existsSync(join(root, file))) continue;
    const plugin = JSON.parse(readFileSync(join(root, file), "utf8"));
    if (plugin.private !== true) report(`${file} must be private.`, file);
    for (const problem of gallery(join(root, folder), plugin)) report(problem, file);
    if (!plugin.pi?.extensions?.length) report(`${file} declares no extensions.`, file);
    for (const entry of plugin.pi?.extensions ?? []) {
      const path = "./" + posix.join(folder, entry);
      if (!extensions.delete(path)) report(`Missing extension: ${path}.`);
    }
    for (const [name, version] of Object.entries(plugin.dependencies ?? {})) {
      dependencies.add(name);
      if (manifest.dependencies?.[name] !== version) report(`${name} must match ${folder}: ${version}.`);
    }
    folders.push(folder);
  }
  if (!folders.length) report("No plugins found under Pi/.");
  for (const path of extensions) report(`Unknown extension: ${path}.`);
  for (const name of Object.keys(manifest.dependencies ?? {}))
    if (!dependencies.has(name)) report(`No plugin depends on ${name}.`);
  return { folders, problems };
}
