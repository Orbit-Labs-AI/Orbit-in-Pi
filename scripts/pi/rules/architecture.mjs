import { realpathSync } from "node:fs";
import { dirname, relative, sep } from "node:path";
import { walk } from "../imports.mjs";
import { violation } from "./tool.mjs";

export const ARCHITECTURE = "architecture.json";
const KIT = "src/kit";
/** The imports of every source file, as paths inside the tool; the linked kit counts as src/kit. */
export function importGraph(tool) {
  const root = realpathSync(tool.folder);
  const kit = tool.has(KIT) ? realpathSync(tool.path(KIT)) : undefined;
  const inside = (path) => {
    const from = (base, prefix) =>
      path.startsWith(base + sep)
        ? [prefix, relative(base, path).split(sep).join("/")].filter(Boolean).join("/")
        : undefined;
    return (kit && from(kit, KIT)) ?? from(root, "");
  };
  return new Map(tool.sources.map((file) => [file, tool.graph.imports(tool.path(file)).map(inside).filter(Boolean)]));
}

/** The first import cycle through each file, as the path back to it. */
export function cycles(graph) {
  const state = new Map();
  const found = [];
  const visit = (file, path) => {
    state.set(file, "open");
    for (const next of graph.get(file) ?? []) {
      if (state.get(next) === "open") found.push([...path.slice(path.indexOf(next)), next]);
      else if (!state.has(next)) visit(next, [...path, next]);
    }
    state.set(file, "done");
  };
  for (const file of graph.keys()) if (!state.has(file)) visit(file, [file]);
  return found;
}

export function cycleFree(tool, graph = importGraph(tool)) {
  return cycles(graph).map((path) => violation("architecture/cycle", path[0], path.join(" → ")));
}

/** The modules of architecture.json, from the top layer down, between the entry and the kit. */
export function modulesOf(tool) {
  const { layers = [], uses = {} } = JSON.parse(tool.read(ARCHITECTURE) ?? "{}");
  const modules = layers.flatMap(({ name, modules: paths }, level) =>
    paths.map((path) => ({ path, layer: name, level })),
  );
  const entry = { path: "index.ts", layer: "entry", level: -1 };
  return { modules: [entry, ...modules, { path: KIT, layer: "kit", level: layers.length }], uses };
}

const moduleOf = (modules, file) =>
  modules
    .filter(({ path }) => file === path || file.startsWith(`${path}/`))
    .sort((a, b) => b.path.length - a.path.length)[0];

/**
 * architecture.json names the modules of a tool layer by layer. A module imports itself and what lies below it; one
 * beside it only where `uses` says so. That keeps the picture in the documentation and the code the same thing.
 */
export function architecture(tool) {
  if (!tool.isPlugin) return [];
  if (!tool.has(ARCHITECTURE))
    return [
      violation("architecture", ARCHITECTURE, "Name the modules of the tool in architecture.json, layer by layer."),
    ];
  const graph = importGraph(tool);
  const { modules, uses } = modulesOf(tool);
  const unused = new Map(Object.entries(uses).map(([from, peers]) => [from, new Set(peers)]));
  const missing = modules
    .filter(({ path }) => !tool.has(path))
    .map(({ path }) => violation("architecture", ARCHITECTURE, `${path} does not exist.`));
  const crossings = [...graph].flatMap(([file, imports]) => {
    const from = moduleOf(modules, file);
    if (!from) return [violation("architecture", file, "belongs to no module of architecture.json.")];
    return imports.flatMap((target) => {
      const to = moduleOf(modules, target);
      if (!to || to === from || to.level > from.level) return [];
      if (from.level === to.level && uses[from.path]?.includes(to.path)) {
        unused.get(from.path).delete(to.path);
        return [];
      }
      const reason =
        to.level === from.level ? "stands beside it; name it in uses, or move what both need below" : "lies above it";
      return [violation("architecture", file, `imports ${target}, but ${to.path} (${to.layer}) ${reason}.`)];
    });
  });
  const stale = [...unused].flatMap(([from, peers]) =>
    [...peers].map((to) =>
      violation("architecture", ARCHITECTURE, `${from} no longer imports ${to} as a neighbour. Remove it from uses.`),
    ),
  );
  return [...missing, ...crossings, ...stale, ...cycleFree(tool, graph)];
}

/** Every Pi package can import the kit, including those with their own test harness. */
function readersOf(tool) {
  const root = tool.name === "kit" ? dirname(tool.folder) : tool.folder;
  const used = new Map();
  for (const file of walk(root)) {
    for (const { target, names } of tool.graph.read(file).edges) {
      if (!target || file === target) continue;
      const bindings = used.get(target) ?? new Set();
      for (const name of names) bindings.add(name);
      used.set(target, bindings);
    }
  }
  return used;
}

export function deadExports(tool) {
  const used = readersOf(tool);
  const entries = new Set(["index.ts", ...(tool.manifest.orbit?.entries ?? [])]);
  return tool.sources
    .filter((file) => !entries.has(file) && !file.startsWith("vendor/"))
    .flatMap((file) => {
      const path = realpathSync(tool.path(file));
      const imported = used.get(path);
      if (imported?.has("*")) return [];
      return tool.graph
        .read(path)
        .exports.filter((name) => !imported?.has(name))
        .map((name) =>
          violation("source/dead-export", file, `Nothing imports ${name}: remove it, or stop exporting it.`),
        );
    });
}
