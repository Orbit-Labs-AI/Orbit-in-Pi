import { existsSync, lstatSync, readlinkSync } from "node:fs";
import { runtime } from "../runtime.mjs";
import { lineOf, violation } from "./tool.mjs";

const SCRIPTS = { test: "test.mjs", typecheck: "typecheck.mjs", "link-host-types": "link-host-types.mjs" };
const SHIPPED = ["README.md", "README.zh-CN.md", "CHANGELOG.md", "CHANGELOG.zh-CN.md", "LICENSE"];
const CODE_FOLDERS = ["src", "bin", "pi", "vendor", "test", "scripts"];
const KIT = "../../kit/src";

export function naming(tool) {
  const out = [];
  const pattern = tool.category === "Pi" ? /^pi(?:-[a-z0-9]+)+$/ : /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
  if (!["Pi", "MCP"].includes(tool.category) || !pattern.test(tool.name)) {
    out.push(violation("naming/folder", ".", `A plugin lives in Pi/pi-<name>, not ${tool.category}/${tool.name}.`));
  }
  const expected = `@orbit-labs-ai/${tool.name}`;
  if (tool.manifest.name !== expected)
    out.push(
      violation("package/name", "package.json", `The package is named ${tool.manifest.name}; expected ${expected}.`),
    );
  if (tool.manifest.license !== "MIT") out.push(violation("package/license", "package.json", "The license is MIT."));
  return out;
}

/** One `test` script: areas, lanes and changes are its arguments, not scripts of their own. */
export function scripts(tool) {
  const defined = tool.manifest.scripts ?? {};
  return Object.entries(SCRIPTS).flatMap(([name, script]) => {
    if (defined[name]?.includes(`scripts/pi/${script}`)) return [];
    return [violation("package/scripts", "package.json", `${name} runs ../../scripts/pi/${script}.`)];
  });
}

export function packageFiles(tool) {
  const listed = tool.manifest.files;
  if (!Array.isArray(listed))
    return [violation("package/files", "package.json", "package.json needs a files allowlist.")];
  const entries = new Set(listed.map((entry) => String(entry).replace(/^\.\//, "").replace(/\/$/, "")));
  const problems = [...SHIPPED, ...(tool.isPlugin ? ["index.ts", "src"] : [])]
    .filter((entry) => !entries.has(entry))
    .map((entry) => `files must list ${entry}.`);
  for (const entry of entries) {
    if (/^(?:test|scripts|node_modules)(?:\/|$)|^\.(?!claude-plugin(?:\/|$))/.test(entry))
      problems.push(`files must not ship ${entry}.`);
    else if (!/[*?[]/.test(entry) && !tool.has(entry)) problems.push(`files lists ${entry}, which does not exist.`);
  }
  if (!problems.length) {
    try {
      runtime(tool.folder, tool.manifest, { graph: tool.graph });
    } catch (error) {
      problems.push(error.message);
    }
  }
  return problems.map((message) => violation("package/files", "package.json", message));
}

/** What the drawings and screenshots of a README are made from. */
const DOC_SOURCES = new Set(["docs/figures.mjs", "docs/screens.mjs"]);

export function layout(tool) {
  const contracts = new Set(tool.manifest.orbit?.contracts ?? []);
  return tool.files.flatMap((file) => {
    if (contracts.has(file)) return [];
    if (!/\.(?:m?ts|m?js)$/.test(file) || file === "index.ts" || DOC_SOURCES.has(file)) return [];
    if (CODE_FOLDERS.some((folder) => file.startsWith(`${folder}/`))) return [];
    return [violation("layout", file, `Code lives in ${CODE_FOLDERS.join(", ")}; index.ts is only the entry.`)];
  });
}

/** One core, linked: a copy would be a second version of it. */
export function kit(tool) {
  if (!tool.isPlugin) return [];
  const link = tool.path("src/kit");
  const linked = existsSync(link) && lstatSync(link).isSymbolicLink() && readlinkSync(link) === KIT;
  return [
    ...(linked ? [] : [violation("kit/link", "src/kit", `src/kit is a link to ${KIT}: ln -s ${KIT} src/kit`)]),
    ...(tool.files.some((file) => file.startsWith("src/shared/"))
      ? [violation("kit/link", "src/shared", "The shared copies are gone; import from src/kit.")]
      : []),
  ];
}

export function identity(tool) {
  if (!tool.isPlugin) return [];
  const text = tool.identity;
  const at = (message, line) => violation("identity", "src/identity.ts", message, line);
  if (!/export const IDENTITY\b[^=]*=\s*definePackage\(/.test(text))
    return [
      at(
        "src/identity.ts exports IDENTITY = definePackage(import.meta.url, …), which reads name and version from package.json.",
      ),
    ];
  const version = /["'\x60]\d+\.\d+\.\d+["'\x60]/.exec(text);
  const dataDir = /dataDir:\s*["']([^"']+)["']/.exec(text)?.[1];
  return [
    ...(version ? [at("A version written here drifts from package.json.", lineOf(text, version.index))] : []),
    ...(dataDir === tool.name ? [] : [at(`dataDir is ${dataDir}; expected ${tool.name}.`)]),
    ...(tool.command ? [] : [at("IDENTITY names its command.")]),
  ];
}
