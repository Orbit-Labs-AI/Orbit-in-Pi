import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { ModuleGraph, walk } from "../imports.mjs";
import { parseJsonc } from "../jsonc.mjs";

const SOURCE = /\.(?:m?ts|m?js)$/;
/** Where the runtime code of a tool lives. */
const CODE = /^(?:index\.ts$|src\/|pi\/|bin\/)/;

/** What the rules look at: a tool's folder, manifest and files. */
export class Tool {
  constructor(folder) {
    this.folder = folder;
    this.graph = new ModuleGraph(folder);
    this.name = basename(folder);
    this.category = basename(dirname(folder));
    this.manifest = parseJsonc(this.read("package.json") ?? "{}", join(folder, "package.json"));
    this.files = walk(folder).map((path) => relative(folder, path).split(sep).join("/"));
    this.identity = this.read("src/identity.ts") ?? "";
    this.command = /command:\s*["']([^"']+)["']/.exec(this.identity)?.[1];
  }

  /** Built on the shared core. Translator is not: it also serves Claude Code and is plain JavaScript. */
  get isPlugin() {
    return this.category === "Pi" && this.name.startsWith("pi-");
  }

  get envPrefix() {
    return `${this.category === "Pi" ? "PI_" : ""}${this.name.replace(/^pi-/, "").replaceAll("-", "_").toUpperCase()}_`;
  }

  get sources() {
    return this.files.filter((file) => CODE.test(file) && SOURCE.test(file) && !file.endsWith(".d.mts"));
  }

  path(file) {
    return join(this.folder, file);
  }

  has(file) {
    return existsSync(this.path(file));
  }

  read(file) {
    try {
      return readFileSync(this.path(file), "utf8");
    } catch {
      return undefined;
    }
  }
}

export const lineOf = (text, index) => text.slice(0, index).split("\n").length;

export function violation(rule, file, message, line) {
  return line ? { rule, file, line, message } : { rule, file, message };
}
